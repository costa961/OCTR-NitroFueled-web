/* Runs the linked program: threads, memory, locks, files and clocks of the PS4 kernel, for WebAssembly.
 * The contracts follow the native port (src/runtime_*.c). A function that is not here stops the program with its
 * name: nothing pretends to succeed. Addresses: harness.h's IMAGE for the program; the rest below. */
#include "x64rt.h"
#include "table.h"
#include "boot_table.h"
#include "support.h"
#define EXPORT(n) __attribute__((export_name(#n)))
#define HOST(n) __attribute__((import_module("env"),import_name(#n)))
/* guest address space */
#define HEAP UINT64_C(0x04000000)            /* the runtime's own objects, up to STUBS */
#define FLEX UINT64_C(0x24000000)            /* flexible memory and reserved ranges, up to DIRECT */
#define DIRECT UINT64_C(0x60000000)          /* direct memory: physical offset p is always at DIRECT+p */
#define POOL ((settings[9]?UINT64_C(5568):UINT64_C(5056))<<20)     /* a PS4 Pro has more */
#define PAGE UINT64_C(16384)
#define ERR(n) ((uint64_t)(uint32_t)(0x80020000u|(n)))
HOST(log) void host_log(const char *f,uint64_t a,uint64_t b,uint64_t c,uint64_t d);
HOST(stop) _Noreturn void host_stop(const char *f,uint64_t a,uint64_t b,uint64_t c,uint64_t d);
HOST(spawn) void host_spawn(uint64_t thread);
HOST(leave) _Noreturn void host_leave(void);  /* unwinds the thread, by throwing */
HOST(pause) void host_pause(void);            /* a moment, without giving the processor away */
HOST(now) double host_now(int real);          /* nanoseconds */
HOST(open) int host_open(const char *path,int flags,int mode);
HOST(close) int host_close(int fd);
HOST(read) int64_t host_read(int fd,uint64_t at,uint64_t n,int64_t offset);
HOST(write) int64_t host_write(int fd,uint64_t at,uint64_t n,int64_t offset);
HOST(path) int host_path(int what,const char *path,const char *other,uint64_t n);   /* mkdir rmdir unlink rename truncate ftruncate mkdir-all */
HOST(list) int64_t host_list(const char *path,uint64_t at,uint64_t n);   /* 'd' or 'f', the name, 0; for each entry */
HOST(stat) int host_stat(const char *path,int fd,double *out);   /* directory?, size, seconds */
HOST(random) void host_random(uint64_t at,uint64_t n);
#define LOG(f,...) LOG_(f,##__VA_ARGS__,0,0,0,0)
#define LOG_(f,a,b,c,d,...) host_log(f,(uint64_t)(a),(uint64_t)(b),(uint64_t)(c),(uint64_t)(d))
#define STOP(f,...) STOP_(f,##__VA_ARGS__,0,0,0,0)
#define STOP_(f,a,b,c,d,...) host_stop(f,(uint64_t)(a),(uint64_t)(b),(uint64_t)(c),(uint64_t)(d))
#define A0 c->gpr[7]
#define A1 c->gpr[6]
#define A2 c->gpr[2]
#define A3 c->gpr[1]
#define A4 c->gpr[8]
#define A5 c->gpr[9]
#define Q(a) (*(uint64_t*)P(a))
#define D(a) (*(uint32_t*)P(a))

/* ---- waiting ---- */
static uint64_t now(void){return (uint64_t)host_now(0);}
static void wake(uint32_t *a,int n){__builtin_wasm_memory_atomic_notify((int*)a,n<0?UINT32_MAX:(uint32_t)n);}
static int wait_raw(uint32_t *a,uint32_t v,int64_t ns){return __builtin_wasm_memory_atomic_wait32((int*)a,(int)v,ns);}
/* On Windows the browser may end a wait only when the system's clock ticks, every 15.6 ms: 0.2 ms asked for, 15 slept. So one
 * thread watches the time for all: who sleeps until a moment leaves it here, and is woken then. The clock sleeps too while the
 * next moment is further than such a tick, and watches without sleeping for the rest. */
static struct { uint32_t used,bell; uint64_t due; uint32_t *at; } alarms[128];
static uint32_t alarms_top,clock_on,clock_kick,clock_asleep;
static void clock_main(void){
    static uint32_t never;uint64_t slack=2000000,t=now();for(int i=0;i<4;++i)wait_raw(&never,0,1000000);if(now()-t>10000000)slack=18000000;
    LOG("clock: a wait of 1 ms takes %d us",(now()-t)/4000);__atomic_store_n(&clock_on,1,5);
    for(;;){uint32_t k=__atomic_load_n(&clock_kick,5),n=__atomic_load_n(&alarms_top,5);uint64_t next=~UINT64_C(0);t=now();
        for(uint32_t i=0;i<n;++i){uint64_t due=__atomic_load_n(&alarms[i].due,5);if(due&&due<=t)wake(__atomic_load_n(&alarms[i].at,5),-1);if(due&&due<next)next=due;}
        if(next<=t+slack){host_pause();continue;}
        int64_t ns=next==~UINT64_C(0)?-1:(int64_t)(next-slack-t);__atomic_store_n(&clock_asleep,1,5);
        if(wait_raw(&clock_kick,k,ns)==2){uint64_t late=now()-t-(uint64_t)ns+1000000;if(late>slack)slack=late<18000000?late:18000000;}
        __atomic_store_n(&clock_asleep,0,5);}}
/* until *a is no longer v and somebody says so (0, or 1 if it was not from the start), or ns are over (2; -1: never). No a: only the time */
static int sleep_on(uint32_t *a,uint32_t v,int64_t ns){
    static uint32_t never;int r;
    if(ns<0){do r=wait_raw(a,v,-1);while(!r&&__atomic_load_n(a,5)==v);return r;}      /* the clock woke somebody else here */
    uint32_t k=0;if(__atomic_load_n(&clock_on,5))for(uint32_t z=0;k<128&&!__atomic_compare_exchange_n(&alarms[k].used,&z,1,0,5,5);++k)z=0;else k=128;
    if(k==128)return wait_raw(a?a:&never,a?v:0,ns);
    uint32_t top=__atomic_load_n(&alarms_top,5);while(top<=k&&!__atomic_compare_exchange_n(&alarms_top,&top,k+1,0,5,5)){}
    if(!a){a=&alarms[k].bell;v=0;}uint64_t t=now(),end=t+(uint64_t)ns;
    __atomic_store_n(&alarms[k].at,a,5);__atomic_store_n(&alarms[k].due,end,5);__atomic_add_fetch(&clock_kick,1,5);if(__atomic_load_n(&clock_asleep,5))wake(&clock_kick,1);
    for(r=2;t<end;t=now()){r=wait_raw(a,v,(int64_t)(end-t));if(r==1||__atomic_load_n(a,5)!=v)break;r=2;}
    if(r==2&&__atomic_load_n(a,5)!=v)r=0;
    __atomic_store_n(&alarms[k].due,0,5);__atomic_store_n(&alarms[k].used,0,5);return r;}
__attribute__((no_builtin)) size_t strlen(const char *s){size_t n=0;while(s[n])++n;return n;}
typedef struct { uint32_t v; } Lock;
static void lock(Lock *l){uint32_t z=0;if(__atomic_compare_exchange_n(&l->v,&z,1,0,5,5))return;
    while(__atomic_exchange_n(&l->v,2,5))sleep_on(&l->v,2,-1);}
static void unlock(Lock *l){if(__atomic_exchange_n(&l->v,0,5)==2)wake(&l->v,1);}

/* ---- the runtime's heap: zeroed, never reused ---- */
static uint64_t heap_at=HEAP;
static void *halloc(uint64_t n){uint64_t a=__atomic_fetch_add(&heap_at,(n+63)&~UINT64_C(63),5);
    if(a+n>STUBS)STOP("the runtime's heap is full");return P(a);}

/* ---- threads ---- */
#define KEYS 256
typedef struct { uint32_t magic; int detached,policy,prio,inherit; uint64_t stack,guard,affinity,stack_at; } Attr;
typedef struct Thread {
    Ctx ctx; uint64_t entry,argument,result,tls,host_stack,keys[KEYS],blocks[8]; Attr attr;
    uint32_t id,done,started,gone; uint64_t stack_size; int joined; char name[32]; int32_t err,net_err;
    uint32_t last[16],lasts;                  /* the last imports called, for reports */
} Thread;
static uint32_t thread_ids; static Thread *all[512];
static Thread *self(Ctx *c){return (Thread*)P(Q(c->fs+16));}
static uint32_t *slots_;                      /* address -> index + 1 */
#define SLOTS (1u<<20)
static uint32_t slot(uint32_t a){return (a*2654435761u)>>12;}
static uint32_t find(uint64_t a){
    if(a-IMAGE<UINT32_MAX){uint32_t o=a-IMAGE,k=slot(o);for(;slots_[k];k=(k+1)%SLOTS)if(offsets[slots_[k]-1]==o)return slots_[k];}
    return 0;
}
static void import(Ctx *c,uint32_t k);
void icall(Ctx *c,uint64_t a){
    uint32_t k=find(a);
    if(k){wasm_funcs[k-1](c);return;}
    if(a-STUBS<16*(uint64_t)NIMPORTS){import(c,(a-STUBS)/16);return;}
    STOP("call to %x, which is not code (return address %x)",a,Q(c->gpr[4]));
}
void trap(Ctx *c,uint64_t a){(void)c;STOP("the program stopped itself, or reached code without a translation, at +%x",a-IMAGE);}
static uint64_t call(Ctx *c,uint64_t f,uint64_t a,uint64_t b,uint64_t d){
    c->gpr[7]=a;c->gpr[6]=b;c->gpr[2]=d;c->gpr[4]-=8;Q(c->gpr[4])=0;icall(c,f);return c->gpr[0];}
/* from inside an import: the guest's registers other than the result survive as a C call leaves them */
static uint64_t callback(Ctx *c,uint64_t f,uint64_t a,uint64_t b){
    uint64_t sp=c->gpr[4];c->gpr[4]=((sp-256)&~UINT64_C(15));uint64_t r=call(c,f,a,b,0);c->gpr[4]=sp;return r;}
uint64_t guest_tsc(void){return now();}
void guest_cpuid(uint32_t l,uint32_t s,uint32_t *r){   /* the console's CPU (AMD Jaguar) */
    (void)s;r[0]=r[1]=r[2]=r[3]=0;
    if(l==0){r[0]=13;r[1]=0x68747541;r[3]=0x69746e65;r[2]=0x444d4163;}
    if(l==1){r[0]=0x00710f13;r[1]=0x00080800;r[2]=0x3ed8220b;r[3]=0x178bfbff;}
    if(l==7)r[1]=8;
    if(l==0x80000000)r[0]=0x8000001e;
}
static void copy_name(char *d,uint64_t s){int i=0;if(s)for(;i<31&&LD8(s+i);++i)d[i]=LD8(s+i);d[i]=0;}
static Thread *new_thread(const Attr *a,uint64_t name){
    Thread *t=halloc(sizeof *t);
    t->attr=(Attr){0x41545452,0,1,700,0,1<<20,0,0x7f,0};if(a)t->attr=*a;copy_name(t->name,name);
    uint64_t n=t->attr.stack<65536?65536:t->attr.stack;n+=262144;
    static Lock l;Thread *o=0;lock(&l);        /* the stacks of a thread whose worker has left are used again */
    for(uint32_t i=2;i<=thread_ids&&i<512&&!o;++i)if(all[i]&&__atomic_load_n(&all[i]->gone,5)==1&&all[i]->stack_size>=n&&all[i]->stack_size<=2*n){o=all[i];o->gone=2;}
    unlock(&l);
    if(o){n=t->stack_size=o->stack_size;t->attr.stack_at=o->attr.stack_at;t->host_stack=o->host_stack;}
    else{t->stack_size=n;t->attr.stack_at=(uint64_t)halloc(n);t->host_stack=(uint64_t)halloc(2<<20)+(2<<20);}
    uint64_t offset=(MAIN_TLS[2]+MAIN_TLS[3]-1)&~(MAIN_TLS[3]-1),block=(uint64_t)halloc(offset+256+64);
    t->tls=block+((-offset)&63)+offset;
    __builtin_memcpy(P(t->tls-offset),P(IMAGE+MAIN_TLS[0]),MAIN_TLS[1]);
    Q(t->tls)=t->tls;Q(t->tls+16)=(uint64_t)t;
    t->ctx.fs=t->tls;t->ctx.mxcsr=0x9fc0;t->ctx.cw=0x37f;t->ctx.gpr[4]=(t->attr.stack_at+n-64)&~UINT64_C(15);
    t->id=__atomic_add_fetch(&thread_ids,1,5);if(t->id<512)all[t->id]=t;
    return t;
}
static uint64_t thread_dtors;
static struct { uint32_t used; uint64_t destructor; } keys[KEYS];
static void ending(Thread *t){
    Ctx *c=&t->ctx;
    if(thread_dtors)callback(c,thread_dtors,0,0);
    for(int round=0;round<4;++round)for(int i=1;i<KEYS;++i){uint64_t v=t->keys[i];
        if(v&&keys[i].used&&keys[i].destructor){t->keys[i]=0;callback(c,keys[i].destructor,v,0);}}
}
static void gpu_main(void);
EXPORT(thread_run) void thread_run(Thread *t){__atomic_store_n(&t->started,1,5);if(t->entry==1)gpu_main();else if(t->entry==2)clock_main();else t->result=call(&t->ctx,t->entry,t->argument,0,0);}
EXPORT(thread_end) uint64_t thread_end(Thread *t){ending(t);LOG("thread %d '%s' ended",t->id,t->name);
    __atomic_store_n(&t->done,1,5);wake(&t->done,-1);return (uint64_t)&t->gone;}
EXPORT(thread_stack) uint64_t thread_stack(Thread *t){return t->host_stack;}
#define F(n) static uint64_t n(Ctx *c)
F(nothing){(void)c;return 0;}
static Attr *attr(uint64_t slot){Attr *a=slot?(Attr*)P(Q(slot)):0;return a&&a->magic==0x41545452?a:0;}
F(attr_init){if(!A0)return ERR(22);Attr *a=halloc(sizeof *a);*a=(Attr){0x41545452,0,1,700,0,1<<20,0,0x7f,0};Q(A0)=(uint64_t)a;return 0;}
F(attr_destroy){if(!attr(A0))return ERR(22);attr(A0)->magic=0;Q(A0)=0;return 0;}
#define ATTR(n,test,body) F(n){Attr *a=attr(A0);if(!a||!(test))return ERR(22);body;return 0;}
ATTR(attr_set_stack,A1>=16384,a->stack=A1) ATTR(attr_set_detach,(uint32_t)A1<2,a->detached=A1)
ATTR(attr_get_detach,A1,D(A1)=a->detached) ATTR(attr_set_policy,(uint32_t)A1-1<3,a->policy=A1)
ATTR(attr_set_inherit,(uint32_t)A1==0||(uint32_t)A1==4,a->inherit=A1) ATTR(attr_set_param,A1,a->prio=D(A1))
ATTR(attr_set_affinity,1,a->affinity=A1) ATTR(attr_get_affinity,A1,Q(A1)=a->affinity)
F(attr_get_stack){Attr *a=attr(A0);if(!a||!A1||!A2)return ERR(22);Q(A1)=a->stack_at;Q(A2)=a->stack;return 0;}
F(attr_get){Thread *t=(Thread*)P(A0);Attr *a=attr(A1);if(!t)return ERR(3);if(!a)return ERR(22);*a=t->attr;return 0;}
static uint64_t create(uint64_t out,uint64_t at,uint64_t entry,uint64_t argument,uint64_t name){
    if(!out||!entry||(at&&!attr(at)))return ERR(22);
    Thread *t=new_thread(at?attr(at):0,name);t->entry=entry;t->argument=argument;Q(out)=(uint64_t)t;
    LOG("thread %d '%s' created, entry +%x",t->id,t->name,entry-IMAGE);host_spawn((uint64_t)t);return 0;}
F(thread_create){return create(A0,A1,A2,A3,A4);}
F(thread_join){Thread *t=(Thread*)P(A0);if(!t)return ERR(3);if(t==self(c))return ERR(11);if(t->joined||t->attr.detached)return ERR(22);
    t->joined=1;while(!__atomic_load_n(&t->done,5))sleep_on(&t->done,0,-1);if(A1)Q(A1)=t->result;return 0;}
F(thread_detach){Thread *t=(Thread*)P(A0);if(!t)return ERR(3);if(t->attr.detached)return ERR(22);t->attr.detached=1;return 0;}
F(thread_exit){self(c)->result=A0;host_leave();}
F(thread_self){return (uint64_t)self(c);}
F(thread_equal){return A0==A1;}
F(thread_yield){(void)c;sleep_on(0,0,50000);return 0;}
F(thread_get_prio){if(!A0)return ERR(3);if(!A1)return ERR(22);D(A1)=((Thread*)P(A0))->attr.prio;return 0;}
F(thread_set_prio){if(!A0)return ERR(3);((Thread*)P(A0))->attr.prio=A1;return 0;}
F(thread_set_affinity){if(!A0)return ERR(3);((Thread*)P(A0))->attr.affinity=A1;return 0;}
F(thread_get_affinity){if(!A0)return ERR(3);if(!A1)return ERR(22);Q(A1)=((Thread*)P(A0))->attr.affinity;return 0;}
F(thread_get_name){if(!A0)return ERR(3);if(!A1)return ERR(22);__builtin_memcpy(P(A1),((Thread*)P(A0))->name,32);return 0;}
F(thread_get_id){return self(c)->id;}
F(error_at){return (uint64_t)&self(c)->err;}
static uint64_t posix(uint64_t r){return r&0xffff;}
static uint64_t fail(Ctx *c,int e){self(c)->err=e;return (uint64_t)(int64_t)-1;}
/* keys and once */
static Lock key_lock;
F(key_create){if(!A0)return ERR(22);lock(&key_lock);for(int i=1;i<KEYS;++i)if(!keys[i].used){keys[i].used=1;keys[i].destructor=A1;
    unlock(&key_lock);D(A0)=i;return 0;}unlock(&key_lock);return ERR(35);}
F(key_delete){uint32_t k=A0;if(!k||k>=KEYS||!keys[k].used)return ERR(22);keys[k].used=0;keys[k].destructor=0;return 0;}
F(key_set){uint32_t k=A0;if(!k||k>=KEYS||!keys[k].used)return ERR(22);self(c)->keys[k]=A1;return 0;}
F(key_get){uint32_t k=A0;return k&&k<KEYS?self(c)->keys[k]:0;}
F(once){uint64_t o=A0,f=A1;if(!o||!f)return ERR(22);uint32_t *s=P(o);
    for(;;){uint32_t v=__atomic_load_n(s,5);if(v==1)return 0;
        if(!v&&__atomic_compare_exchange_n(s,&v,2,0,5,5)){callback(c,f,0,0);__atomic_store_n(s,1,5);wake(s,-1);return 0;}
        if(v==2)sleep_on(s,2,-1);}}
/* thread-local data of the modules (the eboot's own is below the thread pointer) */
F(tls_address){uint64_t m=Q(A0),o=Q(A0+8);if(m<2||m-2>=NMODULES)STOP("thread data of module %d",m);
    const uint64_t *d=MODULES[m-2];Thread *t=self(c);if(o>=d[4])STOP("thread data of module %d at %x",m,o);
    if(!t->blocks[m]){t->blocks[m]=(uint64_t)halloc(d[4]);__builtin_memcpy(P(t->blocks[m]),P(IMAGE+d[3]),d[5]);}
    return t->blocks[m]+o;}
F(set_dtors){thread_dtors=A0;return 0;}
F(count_up){if(A0)__atomic_fetch_add((uint64_t*)P(A0),1,5);return 0;}
F(count_down){if(A0)__atomic_fetch_sub((uint64_t*)P(A0),1,5);return 0;}

/* ---- mutexes, conditions, read-write locks, semaphores, event flags ---- */
typedef struct { uint32_t type; } MutexAttr;
typedef struct { Lock l; uint32_t type,owner,depth; } Mutex;
F(mattr_init){if(!A0)return ERR(22);MutexAttr *a=halloc(sizeof *a);a->type=1;Q(A0)=(uint64_t)a;return 0;}
F(mattr_type){if(!A0||!Q(A0)||(uint32_t)A1-1>3)return ERR(22);((MutexAttr*)P(Q(A0)))->type=A1;return 0;}
F(mattr_protocol){return A0&&Q(A0)&&(uint32_t)A1<3?0:ERR(22);}
F(mattr_destroy){if(!A0||!Q(A0))return ERR(22);Q(A0)=0;return 0;}
static uint64_t made(uint64_t slot,uint64_t size,uint32_t type){   /* an object made on first use (static initializers: 0, 1) */
    uint64_t v=__atomic_load_n((uint64_t*)P(slot),5);if(v>1)return v;
    uint64_t n=(uint64_t)halloc(size);if(size==sizeof(Mutex))((Mutex*)P(n))->type=type?type:v?4:1;
    return __atomic_compare_exchange_n((uint64_t*)P(slot),&v,n,0,5,5)?n:v;}
F(mutex_init){if(!A0)return ERR(22);Q(A0)=0;made(A0,sizeof(Mutex),A1&&Q(A1)?((MutexAttr*)P(Q(A1)))->type:1);return 0;}
F(mutex_destroy){if(!A0||!Q(A0))return ERR(22);Q(A0)=0;return 0;}
static uint64_t acquire(Ctx *c,uint64_t slot,int64_t ns){           /* ns: -1 for ever, 0 try */
    if(!slot)return ERR(22);Mutex *m=P(made(slot,sizeof(Mutex),0));uint32_t me=self(c)->id,z=0;
    if(__atomic_load_n(&m->owner,5)==me){if(m->type==2){m->depth++;return 0;}return ns?ERR(11):ERR(16);}
    if(!__atomic_compare_exchange_n(&m->l.v,&z,1,0,5,5)){
        if(!ns)return ERR(16);uint64_t end=now()+ns;
        while(__atomic_exchange_n(&m->l.v,2,5)){int64_t left=-1;if(ns>0){left=(int64_t)(end-now());if(left<=0)return ERR(60);}sleep_on(&m->l.v,2,left);}}
    __atomic_store_n(&m->owner,me,5);m->depth=1;return 0;}
static uint64_t release(Ctx *c,uint64_t slot){
    if(!slot)return ERR(22);Mutex *m=P(made(slot,sizeof(Mutex),0));if(__atomic_load_n(&m->owner,5)!=self(c)->id)return ERR(1);
    if(--m->depth)return 0;__atomic_store_n(&m->owner,0,5);unlock(&m->l);return 0;}
F(mutex_lock){return acquire(c,A0,-1);} F(mutex_try){return acquire(c,A0,0);}
F(mutex_timed){uint32_t us=A1;return acquire(c,A0,us?us*INT64_C(1000):1);} F(mutex_unlock){return release(c,A0);}
F(cond_init){if(!A0)return ERR(22);Q(A0)=0;made(A0,64,0);return 0;} F(cond_destroy){if(!A0)return ERR(22);Q(A0)=0;return 0;}
static uint64_t cond_sleep(Ctx *c,uint64_t cond,uint64_t mutex,int64_t ns){
    if(!cond||!mutex)return ERR(22);uint32_t *seq=P(made(cond,64,0)),s=__atomic_load_n(seq,5);Mutex *m=P(made(mutex,sizeof(Mutex),0));
    if(m->owner!=self(c)->id)return ERR(1);uint32_t depth=m->depth;m->depth=1;release(c,mutex);
    int r=sleep_on(seq,s,ns);acquire(c,mutex,-1);m->depth=depth;return r==2?ERR(60):0;}
F(cond_wait){return cond_sleep(c,A0,A1,-1);} F(cond_timed){return cond_sleep(c,A0,A1,(uint32_t)A2*INT64_C(1000));}
F(cond_signal){if(!A0)return ERR(22);uint32_t *s=P(made(A0,64,0));__atomic_fetch_add(s,1,5);wake(s,1);return 0;}
F(cond_broadcast){if(!A0)return ERR(22);uint32_t *s=P(made(A0,64,0));__atomic_fetch_add(s,1,5);wake(s,-1);return 0;}
F(rw_init){if(!A0)return ERR(22);Q(A0)=0;made(A0,64,0);return 0;} F(rw_destroy){if(!A0)return ERR(22);Q(A0)=0;return 0;}
#define WRITER 0x80000000u
static uint64_t rw(uint64_t slot,int write,int wait){if(!slot)return ERR(22);uint32_t *s=P(made(slot,64,0));
    for(;;){uint32_t v=__atomic_load_n(s,5);if(write?v==0:!(v&WRITER)){if(__atomic_compare_exchange_n(s,&v,write?WRITER:v+1,0,5,5))return 0;continue;}
        if(!wait)return ERR(16);sleep_on(s,v,-1);}}
F(rw_read){return rw(A0,0,1);} F(rw_write){return rw(A0,1,1);} F(rw_try_read){return rw(A0,0,0);} F(rw_try_write){return rw(A0,1,0);}
F(rw_unlock){if(!A0)return ERR(22);uint32_t *s=P(made(A0,64,0)),v=__atomic_load_n(s,5);if(!v)return ERR(1);
    while(!__atomic_compare_exchange_n(s,&v,v&WRITER?0:v-1,0,5,5)){}wake(s,-1);return 0;}
typedef struct { Lock l; uint32_t seq,used; uint64_t bits; int32_t count,max; } Event;
static Event events[4096]; static uint32_t event_count;
static Event *event(uint32_t id){return id&&id<4096&&events[id].used?&events[id]:0;}
static uint32_t event_new(void){uint32_t i=__atomic_add_fetch(&event_count,1,5);if(i>=4096)STOP("too many semaphores and event flags");events[i].used=1;return i;}
static void changed(Event *e){__atomic_fetch_add(&e->seq,1,5);unlock(&e->l);wake(&e->seq,-1);}
/* waits until ready(e) or the time at *timeout (microseconds) is over */
static uint64_t event_wait(Event *e,int (*ready)(Event*,uint64_t,uint64_t),uint64_t x,uint64_t y,uint64_t out,uint64_t timeout,int block){
    uint64_t start=now(),us=timeout?D(timeout):0;
    for(;;){lock(&e->l);uint64_t bits=e->bits;if(ready(e,x,y)){unlock(&e->l);if(out)Q(out)=bits;
            if(timeout){uint64_t used=(now()-start)/1000;D(timeout)=used<us?us-used:0;}return 0;}
        uint32_t s=e->seq;unlock(&e->l);if(!block)return ERR(16);
        int64_t left=-1;if(timeout){left=(int64_t)(start+us*1000-now());if(left<=0){D(timeout)=0;if(out)Q(out)=bits;return ERR(60);}}
        sleep_on(&e->seq,s,left);if(!e->used)return ERR(13);}}
static int sema_ready(Event *e,uint64_t need,uint64_t y){(void)y;if(e->count<(int32_t)need)return 0;e->count-=(int32_t)need;return 1;}
F(sema_create){if(!A0||(int32_t)A3<0||(int32_t)A4<=0||(int32_t)A3>(int32_t)A4)return ERR(22);uint32_t i=event_new();events[i].count=A3;events[i].max=A4;D(A0)=i;return 0;}
F(sema_wait){Event *e=event(A0);return e?(int32_t)A1<1||(int32_t)A1>e->max?ERR(22):event_wait(e,sema_ready,A1,0,0,A2,1):ERR(3);}
F(sema_poll){Event *e=event(A0);return e?(int32_t)A1<1||(int32_t)A1>e->max?ERR(22):event_wait(e,sema_ready,A1,0,0,0,0):ERR(3);}
F(sema_signal){Event *e=event(A0);if(!e)return ERR(3);lock(&e->l);if((int32_t)A1<=0||e->count>e->max-(int32_t)A1){unlock(&e->l);return ERR(22);}
    e->count+=(int32_t)A1;changed(e);return 0;}
F(event_delete){Event *e=event(A0);if(!e)return ERR(3);lock(&e->l);e->used=0;changed(e);return 0;}
static int flag_ready(Event *e,uint64_t p,uint64_t mode){if(mode&1?(e->bits&p)!=p:!(e->bits&p))return 0;   /* 1 all, 2 any */
    if(mode&0x10)e->bits=0;if(mode&0x20)e->bits&=~p;return 1;}
F(flag_create){if(!A0)return ERR(22);uint32_t i=event_new();events[i].bits=A3;Q(A0)=i;return 0;}
F(flag_wait){Event *e=event(A0);return e?A1?event_wait(e,flag_ready,A1,A2,A3,A4,1):ERR(22):ERR(3);}
F(flag_set){Event *e=event(A0);if(!e)return ERR(3);lock(&e->l);e->bits|=A1;changed(e);return 0;}

/* ---- memory ---- */
typedef struct { uint64_t start,end; int kind,prot,type; } Area;     /* kind: 1 reserved, 2 direct, 3 flexible */
static Area areas[8192]; static int area_count; static Lock memory_lock;
typedef struct { uint64_t start,size; int type,used; } Block; static Block blocks[4096]; static uint64_t flexible;
static void present(uint64_t end){int64_t need=(int64_t)((end+65535)/65536)-(int64_t)__builtin_wasm_memory_size(0);
    if(need>0&&__builtin_wasm_memory_grow(0,(uint64_t)need)==(uint64_t)-1)STOP("the browser gives no more memory: %x bytes wanted",end);}
static void erase(uint64_t a,uint64_t b){                               /* forgets [a,b), splitting what crosses it */
    for(int i=0;i<area_count;++i){Area v=areas[i];if(v.end<=a||v.start>=b)continue;
        areas[i--]=areas[--area_count];if(area_count>8188)STOP("too many memory areas");
        if(v.kind==3)flexible-=(v.end<b?v.end:b)-(v.start>a?v.start:a);
        if(v.start<a){Area l=v;l.end=a;areas[area_count++]=l;}if(v.end>b){Area r=v;r.start=b;areas[area_count++]=r;}
        if(v.start<a||v.end>b)i=-1;}}
static uint64_t free_range(uint64_t size,uint64_t align){
    uint64_t at=(FLEX+align-1)&~(align-1);
    for(int again=1;again;){again=0;for(int i=0;i<area_count;++i)if(areas[i].kind!=2&&areas[i].start<at+size&&areas[i].end>at){at=(areas[i].end+align-1)&~(align-1);again=1;}}
    return at+size<=DIRECT?at:0;}
static Area *area(uint64_t a,int next){Area *best=0;for(int i=0;i<area_count;++i){Area *v=&areas[i];if(a>=v->start&&a<v->end)return v;
    if(next&&v->start>a&&(!best||v->start<best->start))best=v;}return best;}
static uint64_t place(uint64_t slot,uint64_t size,int prot,int flags,uint64_t align,int kind){
    if(!slot||!size||size%PAGE)return ERR(22);if(!align)align=PAGE;uint64_t at=Q(slot);
    if(flags&0x10){if(at<FLEX||at+size>DIRECT)STOP("fixed mapping at %x, %x bytes: outside this address space",at,size);erase(at,at+size);}
    else if(!(at=free_range(size,align)))return ERR(12);
    areas[area_count++]=(Area){at,at+size,kind,prot,0};if(kind==3){flexible+=size;__builtin_memset(P(at),0,size);}
    Q(slot)=at;LOG(kind==1?"memory: reserved %x, %x bytes":"memory: flexible %x, %x bytes, protection %x",at,size,prot);return 0;}
F(direct_size){(void)c;return POOL;}
F(direct_allocate){uint64_t low=A0,high=A1<POOL?A1:POOL,size=A2,align=A3?A3:PAGE;if(!A5||!size||size%PAGE)return ERR(22);
    lock(&memory_lock);uint64_t at=(low+align-1)&~(align-1);int s=-1;
    for(int i=0;i<4096;++i)if(!blocks[i].used){s=i;break;}
    for(int again=1;again;){again=0;for(int i=0;i<4096;++i)if(blocks[i].used&&at<blocks[i].start+blocks[i].size&&blocks[i].start<at+size){
        at=(blocks[i].start+blocks[i].size+align-1)&~(align-1);again=1;}}
    if(s<0||at+size>high){unlock(&memory_lock);return ERR(35);}
    blocks[s]=(Block){at,size,(int)A4,1};unlock(&memory_lock);Q(A5)=at;LOG("memory: direct allocation %x, %x bytes, type %d",at,size,A4);return 0;}
static uint64_t direct_place(uint64_t slot,uint64_t size,int prot,int flags,uint64_t phys){
    if(!slot||!size||size%PAGE||phys%PAGE||phys+size>POOL)return ERR(22);
    uint64_t at=DIRECT+phys;
    if((flags&0x10)&&Q(slot)!=at)STOP("direct memory %x wanted at the fixed address %x",phys,Q(slot));
    lock(&memory_lock);present(at+size);erase(at,at+size);areas[area_count++]=(Area){at,at+size,2,prot,0};unlock(&memory_lock);
    Q(slot)=at;LOG("memory: direct %x mapped at %x, %x bytes",phys,at,size);return 0;}
F(direct_map){return direct_place(A0,A1,A2,A3,A4);}
F(direct_release){uint64_t a=A0,b=A0+A1;lock(&memory_lock);
    for(int i=0;i<4096;++i){Block *k=&blocks[i];if(!k->used||k->start>=b||k->start+k->size<=a)continue;
        if(k->start<a||k->start+k->size>b)STOP("part of a direct block released");k->used=0;}
    for(int i=0;i<area_count;++i)if(areas[i].kind==2&&areas[i].start<DIRECT+b&&areas[i].end>DIRECT+a){
        uint64_t s=areas[i].start>DIRECT+a?areas[i].start:DIRECT+a,e=areas[i].end<DIRECT+b?areas[i].end:DIRECT+b;__builtin_memset(P(s),0,e-s);}
    erase(DIRECT+a,DIRECT+b);unlock(&memory_lock);return 0;}
F(flexible_map){lock(&memory_lock);uint64_t r=flexible+A1>(UINT64_C(448)<<20)?ERR(12):place(A0,A1,A2,A3,0,3);unlock(&memory_lock);return r;}
F(reserve){lock(&memory_lock);uint64_t r=place(A0,A1,0,A2,A3,1);unlock(&memory_lock);return r;}
F(unmap){uint64_t n=(A1+PAGE-1)&~(PAGE-1);lock(&memory_lock);erase(A0,A0+n);unlock(&memory_lock);return 0;}
F(query_protection){lock(&memory_lock);Area *v=area(A0,0);uint64_t r=ERR(13);
    if(v&&v->kind!=1){if(A1)Q(A1)=v->start;if(A2)Q(A2)=v->end;if(A3)D(A3)=v->prot;r=0;}unlock(&memory_lock);return r;}
F(virtual_query){if(!A2||A3!=72)return ERR(22);lock(&memory_lock);Area *v=area(A0,A1&1);uint64_t r=ERR(13),o=A2;
    if(v){__builtin_memset(P(o),0,72);Q(o)=v->start;Q(o+8)=v->end;Q(o+16)=v->kind==2?v->start-DIRECT:0;D(o+24)=v->prot;D(o+28)=v->type;
        D(o+32)=v->kind==3?17:v->kind==2?18:0;r=0;}unlock(&memory_lock);return r;}
F(direct_query){if(!A2||A3<24)return ERR(22);Block *b=0;for(int i=0;i<4096;++i){Block *k=&blocks[i];if(!k->used)continue;
        if(A0>=k->start&&A0<k->start+k->size){b=k;break;}if((A1&1)&&k->start>A0&&(!b||k->start<b->start))b=k;}
    if(!b)return ERR(13);Q(A2)=b->start;Q(A2+8)=b->start+b->size;D(A2+16)=b->type;D(A2+20)=0;return 0;}
F(batch_map){uint64_t e=A0;int n=A1,i=0;uint64_t r=0;   /* {start, offset, length, protection, type, operation} */
    for(;i<n&&!r;++i,e+=32){uint32_t op=D(e+28);uint64_t len=Q(e+16),at=Q(e);
        if(op==0)r=direct_place(e,len,LD8(e+24),0x10,Q(e+8));else if(op==1){lock(&memory_lock);erase(at,at+len);unlock(&memory_lock);}
        else if(op==3){lock(&memory_lock);r=place(e,len,LD8(e+24),0x10,0,3);unlock(&memory_lock);}
        else if(op!=2&&op!=4)r=ERR(22);if(r)break;}
    if(A2)D(A2)=i;return r;}

/* ---- clocks ---- */
static void put_time(uint64_t at,int real,uint64_t unit){uint64_t t=(uint64_t)host_now(real);Q(at)=t/1000000000;Q(at+8)=t%1000000000/unit;}
F(clock_get){uint32_t id=A0;if(!A1||id>19)return ERR(22);put_time(A1,id==0||id==9||id==10||id==13,1);return 0;}
F(day_get){if(A0)put_time(A0,1,1000);return 0;}
static uint64_t started_at;
F(process_time){(void)c;return (now()-started_at)/1000;}
F(tsc_read){(void)c;return now();} F(tsc_frequency){(void)c;return 1000000000;}
static void nap(uint64_t ns){sleep_on(0,0,(int64_t)ns);}
F(usleep_){nap((uint32_t)A0*UINT64_C(1000));return 0;}
F(nanosleep_){if(!A0)return fail(c,22);nap(Q(A0)*1000000000+Q(A0+8));if(A1){Q(A1)=0;Q(A1+8)=0;}return 0;}
F(to_local){if(!A1)return ERR(22);Q(A1)=A0;if(A2)Q(A2)=0;if(A3)D(A3)=0;return 0;}   /* the clock is kept in UTC */

/* ---- files ----
 * /app0 is the program's folder; everything else goes to the user's one. Positions are kept here: any thread may use
 * a file, and the browser has no shared position. */
typedef struct { Lock l; uint32_t used; int flags; uint64_t at; char *names; uint64_t names_size; } File;
static File files[4096]; static char mounts[16][64];       /* /savedataN -> its folder */
static const char *where(uint64_t path,char *out){          /* out: 512 bytes */
    const char *p=P(path);static const char prefix[]="/savedata";int i=0;while(i<9&&p[i]==prefix[i])++i;
    if(i<9||p[9]<'0'||p[9]>'9')return p;int n=p[9]-'0';i=10;if(p[i]>='0'&&p[i]<='9')n=n*10+p[i++]-'0';
    if(n>15||(p[i]&&p[i]!='/')||!mounts[n][0])return p;
    int o=0;for(const char *m=mounts[n];*m;)out[o++]=*m++;for(;p[i]&&o<510;)out[o++]=p[i++];out[o]=0;return out;}
#define WHERE(a) where(a,(char[512]){0})
static File *file(int fd){return fd>=0&&fd<4096&&files[fd].used?&files[fd]:0;}
static int64_t f_open(uint64_t path,int flags,int mode){
    char *names=0;uint64_t size=0;int fd;
    if(flags&0x20000){double d[3];int r=host_stat(WHERE(path),-1,d);if(r)return r;if(!d[0])return -20;    /* a folder: its names */
        names=halloc(size=65536);int64_t n=host_list(WHERE(path),(uint64_t)names,size);if(n<0)return n;size=n;
        static uint32_t folders;fd=2048+__atomic_fetch_add(&folders,1,5);if(fd>=4096)STOP("too many folders opened");}
    else{fd=host_open(WHERE(path),flags,mode);if(fd<0)return fd;if(fd>=2048)STOP("too many files open");}
    files[fd]=(File){{0},1,flags,0,names,size};return fd;}
static int64_t f_close(int fd){File *f=file(fd);if(!f)return -9;f->used=0;return f->names?0:host_close(fd);}
static int64_t f_io(int fd,uint64_t at,uint64_t n,int64_t offset,int write){
    if(write&&(fd==1||fd==2))return host_write(fd,at,n,-1);File *f=file(fd);if(!f||f->names)return -9;
    if(offset>=0)return write?host_write(fd,at,n,offset):host_read(fd,at,n,offset);
    lock(&f->l);if(write&&(f->flags&8)){double d[3];if(!host_stat(0,fd,d))f->at=(uint64_t)d[1];}
    int64_t r=write?host_write(fd,at,n,(int64_t)f->at):host_read(fd,at,n,(int64_t)f->at);if(r>0)f->at+=(uint64_t)r;unlock(&f->l);return r;}
static int64_t f_seek(int fd,int64_t o,int whence){File *f=file(fd);if(!f)return -9;double d[3];
    if(whence==2){int r=host_stat(0,fd,d);if(r)return r;}else if(whence>2||whence<0)return -22;
    lock(&f->l);o+=whence==1?(int64_t)f->at:whence==2?(int64_t)d[1]:0;if(o>=0)f->at=(uint64_t)o;unlock(&f->l);return o<0?-22:o;}
static int64_t f_stat(const char *path,int fd,uint64_t o){double d[3];if(!path&&!file(fd))return -9;
    if(!path&&files[fd].names){d[0]=1;d[1]=d[2]=0;}else{int r=host_stat(path,fd,d);if(r)return r;}
    __builtin_memset(P(o),0,120);ST16(o+8,d[0]?0x41ff:0x81ff);ST16(o+10,1);for(int i=24;i<72;i+=16)Q(o+i)=(uint64_t)d[2];
    Q(o+72)=(uint64_t)d[1];Q(o+80)=((uint64_t)d[1]+511)/512;D(o+88)=65536;Q(o+104)=(uint64_t)d[2];return 0;}
static int64_t f_entries(int fd,uint64_t o,uint64_t size,uint64_t base){     /* number, record size, type, name size, name */
    File *f=file(fd);if(!f)return -9;if(!f->names)return -22;if(base)Q(base)=f->at;uint64_t done=0;
    while(f->at<f->names_size){char *e=f->names+f->at;uint32_t n=0;while(e[n+1])++n;uint32_t r=(8+n+1+7)&~7u;if(done+r>size)break;
        __builtin_memset(P(o),0,r);D(o)=(uint32_t)f->at+1;ST16(o+4,r);ST8(o+6,e[0]=='d'?4:8);ST8(o+7,n);__builtin_memcpy(P(o+8),e+1,n);o+=r;done+=r;f->at+=n+2;}
    return !done&&f->at<f->names_size?-22:(int64_t)done;}
static uint64_t kernel(int64_t r){return r<0?ERR((uint32_t)-r):(uint64_t)r;}
static uint64_t unix_(Ctx *c,int64_t r){return r<0?fail(c,(int)-r):(uint64_t)r;}
F(file_open){return kernel(f_open(A0,A1,A2));} F(file_close){return kernel(f_close(A0));}
F(file_read){return kernel(f_io(A0,A1,A2,-1,0));} F(file_pread){return (int64_t)A3<0?ERR(22):kernel(f_io(A0,A1,A2,A3,0));}
F(file_write){return kernel(f_io(A0,A1,A2,-1,1));} F(file_pwrite){return (int64_t)A3<0?ERR(22):kernel(f_io(A0,A1,A2,A3,1));}
F(file_seek){return kernel(f_seek(A0,A1,A2));} F(posix_close){return unix_(c,f_close(A0));}
F(posix_read){return unix_(c,f_io(A0,A1,A2,-1,0));} F(posix_write){return unix_(c,f_io(A0,A1,A2,-1,1));}
F(file_stat){return A1?kernel(f_stat(WHERE(A0),-1,A1)):ERR(14);} F(file_fstat){return A1?kernel(f_stat(0,A0,A1)):ERR(14);}
F(file_entries){return kernel(f_entries(A0,A1,A2,0));} F(file_entries_base){return kernel(f_entries(A0,A1,A2,A3));}
F(file_mkdir){return kernel(host_path(0,WHERE(A0),0,0));} F(file_rmdir){return kernel(host_path(1,WHERE(A0),0,0));}
F(file_unlink){return kernel(host_path(2,WHERE(A0),0,0));} F(file_rename){return kernel(host_path(3,WHERE(A0),WHERE(A1),0));}
F(file_truncate){return kernel(host_path(4,WHERE(A0),0,A1));} F(file_ftruncate){return file(A0)?kernel(host_path(5,0,(const char*)(uint64_t)(uint32_t)A0,A1)):ERR(9);}

/* ---- process ---- */
static uint64_t canary; static const char progname[]="eboot.bin";
F(proc_param){(void)c;return IMAGE+PROCPARAM;}
static uint64_t heap_api; F(set_heap_api){heap_api=A0;return 0;}
F(exit_){STOP("the program asked to exit, status %d",A0);} F(stack_fail){STOP("the program found its stack damaged (return address +%x)",Q(c->gpr[4])-IMAGE);}
F(raise){STOP("the program raised the debug exception %x (%x)",A0,A1);}
F(no_module){(void)c;return ERR(3);} F(einval){(void)c;return ERR(22);} F(enoent){(void)c;return ERR(2);}
static uint64_t handlers[128];
F(signal_){uint32_t s=A0;if(!s||s>127)return fail(c,22);uint64_t old=handlers[s];handlers[s]=A1;return old;}
F(sigmask){if(A2){Q(A2)=0;Q(A2+8)=0;}return 0;}
F(rusage){if(!A1)return fail(c,22);__builtin_memset(P(A1),0,144);uint64_t t=(now()-started_at)/1000;Q(A1)=t/1000000;Q(A1+8)=t%1000000;return 0;}
F(random_){if(!A0||A1>64)return 0x817c0002;host_random(A0,A1);return 0;}
F(guard_acquire){uint64_t *g=P(A0),me=(uint64_t)self(c)->id<<32;                     /* bit 0: done; high half: the owner */
    for(;;){uint64_t v=0;if(__atomic_load_n(g,5)&1)return 0;if(__atomic_compare_exchange_n(g,&v,me,0,5,5))return 1;
        if(v&1)return 0;if((v>>32)==self(c)->id)STOP("recursive static initialization");thread_yield(c);}}
F(guard_release){__atomic_store_n((uint64_t*)P(A0),1,5);return 0;} F(guard_abort){__atomic_store_n((uint64_t*)P(A0),0,5);return 0;}
F(copy){__builtin_memmove(P(A0),P(A1),A2);return A0;} F(fill){__builtin_memset(P(A0),(int)A1,A2);return A0;}
F(compare){const uint8_t *a=P(A0),*b=P(A1);for(uint64_t i=0;i<A2;++i)if(a[i]!=b[i])return (uint64_t)(int64_t)(a[i]-b[i]);return 0;}
F(length){uint64_t n=0;while(LD8(A0+n))++n;return n;}
F(module_load){LOG("system module %x loaded",(uint32_t)A0);return 0;}
#define POSIX(n) F(posix_##n){return posix(n(c));}
POSIX(attr_init) POSIX(attr_destroy) POSIX(attr_set_detach) POSIX(attr_set_stack) POSIX(thread_create) POSIX(thread_join)
POSIX(mattr_init) POSIX(mattr_type) POSIX(mattr_destroy) POSIX(mutex_init) POSIX(mutex_destroy) POSIX(mutex_lock) POSIX(mutex_try)
POSIX(mutex_unlock) POSIX(cond_wait) POSIX(cond_broadcast) POSIX(rw_read) POSIX(rw_write) POSIX(rw_unlock)
F(posix_clock_get){uint64_t r=clock_get(c);return r?fail(c,r&0xffff):0;}

static int same(const char *a,const char *b){while(*a&&*a==*b)++a,++b;return *a==*b;}
#include "boot_services.h"
#include "gfx.h"
#include "lzma.h"
#include "boot_gpu.h"
/* for ajm.c */
void *host_alloc(uint64_t n){return halloc(n);}
void host_lock(int on){static Lock l;if(on)lock(&l);else unlock(&l);}
_Noreturn void ajm_stop(const char *s){STOP("%s",s);}
#define E(s,f) uint64_t f(Ctx*);
E(,ajm_initialize_) E(,ajm_finalize_) E(,ajm_register_) E(,ajm_unregister_) E(,ajm_create_) E(,ajm_destroy_) E(,ajm_control_) E(,ajm_run_) E(,ajm_start_) E(,ajm_wait_) E(,ajm_cancel_) E(,ajm_dump_) 
#undef E

#define E(n,f) uint64_t f(Ctx*);
#include "gnm_imports.h"
#undef E
typedef uint64_t (*Import)(Ctx*);

static const struct { const char *name; Import f; } table[]={
#define E(n,f) {#n,f},
#include "boot_imports.h"
#include "gnm_imports.h"
};
static Import resolved[NIMPORTS];
static void import(Ctx *c,uint32_t k){
    Thread *t=self(c);t->last[t->lasts++&15]=k;
    if(!resolved[k])STOP("system function not available yet: %s (%s), called from +%x",IMPORTS[k][1],IMPORTS[k][0],Q(c->gpr[4])-IMAGE);
    uint64_t sp=c->gpr[4],r=resolved[k](c);c->gpr[0]=r;c->gpr[4]=sp+8;
}
EXPORT(threads) void threads(void){LOG("runtime heap: %d MB of %d",(heap_at-HEAP)>>20,(STUBS-HEAP)>>20);                    /* where every thread is, for reports */
    for(uint32_t i=1;i<=thread_ids&&i<512;++i){Thread *t=all[i];if(!t||t->done)continue;
        #define LAST(j) (t->lasts>j?IMPORTS[t->last[(t->lasts-1-j)&15]][1]:"-")
        LOG_("thread %d '%s': last called %s, %s",t->id,t->name,LAST(0),LAST(1));}}
EXPORT(init) Thread *init(void){
    extern uint8_t __heap_base;if((uint64_t)&__heap_base>0x03000000)STOP("the runtime's own data reaches its heap");   /* the scratch stack ends at 0x03f00000 */
    slots_=halloc(4ull*SLOTS);
    for(uint32_t i=0;i<NFUNCS;++i){uint32_t k=slot(offsets[i]);while(slots_[k])k=(k+1)%SLOTS;slots_[k]=i+1;}
    host_random((uint64_t)&canary,8);canary&=~UINT64_C(255);started_at=now();
    int known=0;
    for(uint32_t k=0;k<NIMPORTS;++k){
        for(uint32_t i=0;i<sizeof table/sizeof*table;++i)if(same(table[i].name,IMPORTS[k][1])){resolved[k]=table[i].f;++known;break;}
        if(same(IMPORTS[k][1],"__stack_chk_guard"))Q(DATA+64ull*k)=canary;
        if(same(IMPORTS[k][1],"__progname"))Q(DATA+64ull*k)=(uint64_t)progname;
        if(same(IMPORTS[k][1],"Need_sceLibcInternal"))D(DATA+64ull*k)=1;}
    LOG("%d functions, %d of %d system functions",NFUNCS,known,NIMPORTS);
    Attr a={0x41545452,0,1,700,0,8<<20,0,0x7f,0};Thread *t=new_thread(&a,(uint64_t)"main");return t;
}
EXPORT(main_run) void main_run(Thread *t){
    Ctx *c=&t->ctx;t->started=1;Thread *k=new_thread(0,(uint64_t)"clock");k->entry=2;host_spawn((uint64_t)k);
    for(int m=0;m<NMODULES;++m){LOG("starting module %d",m);uint64_t r=call(c,IMAGE+MODULES[m][2],0,0,0);if((uint32_t)r)STOP("module %d failed to start: %x",m,r);}
    LOG("entering the program");
    uint64_t *p=halloc(32);p[0]=1;p[1]=(uint64_t)"/app0/eboot.bin";
    call(c,IMAGE+ENTRY,(uint64_t)p,0,0);STOP("the program's entry point returned");
}
