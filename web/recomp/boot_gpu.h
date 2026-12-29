/* The GPU's command queues. Pictures are not made from these packets: gfx.h draws from the game engine's own state
 * when the engine asks for a draw, as the native port's Direct3D 11 engine does. Here a thread of its own runs what
 * the program waits for: labels, end-of-pipe writes, waits, copies and screen flips, each queue in its order. */
typedef struct { uint64_t at,end; } Span;
typedef struct { Span item[4096]; uint32_t in,out,done; Span stack[8]; int depth; } Queue;
static Queue queues[65];                      /* 0: graphics */
static Lock queue_lock; static uint32_t gpu_kick,gpu_started,gpu_packets_seen[8];
static struct { uint64_t due,arg; int buffer,pending; } flip;
static struct { int buffer; uint64_t arg; } flips_asked[64]; static uint32_t flips_in,flips_out;
static struct { uint64_t ring,read; uint32_t size,at; } compute[65]; static uint32_t computes;
static uint32_t gfx_frame;                    /* frames shown */
static void gpu_wake(void){__atomic_add_fetch(&gpu_kick,1,5);wake(&gpu_kick,1);}
static void enqueue(uint32_t q,uint64_t at,uint64_t words){
    if(!words)return;lock(&queue_lock);Queue *u=&queues[q];if(u->in-u->out>=4096)STOP("GPU queue %d is full",q);
    u->item[u->in&4095]=(Span){at,at+4*words};__atomic_add_fetch(&u->in,1,5);unlock(&queue_lock);gpu_wake();}
static void fence(uint64_t at,uint32_t select,uint64_t value){
    if(select==1)__atomic_store_n((uint32_t*)P(at),(uint32_t)value,5);else if(select==2)__atomic_store_n((uint64_t*)P(at),value,5);
    else if(select==3)__atomic_store_n((uint64_t*)P(at),now()/10,5);else if(select==4)__atomic_store_n((uint64_t*)P(at),now()*8/10,5);
    else if(select)STOP("GPU: end-of-pipe data %d",select);}
static int holds(uint32_t v,uint32_t function,uint32_t ref){
    switch(function){case 0:return 1;case 1:return v<ref;case 2:return v<=ref;case 3:return v==ref;case 4:return v!=ref;case 5:return v>=ref;case 6:return v>ref;}
    STOP("GPU: wait function %d",function);}
/* The packet of sceGnmSubmitAndFlipCommandBuffers. The console waits for the next refresh, so a picture that is a millisecond late
 * costs a whole one more. Here each is due one refresh after the one before was: a late one is shown at once and the next makes up
 * for it; after more than a refresh of delay the count starts again. The browser has a refresh of its own anyway. */
static void ask_flip(void){static uint64_t next;
    if(flips_in==flips_out)STOP("GPU: a flip nobody asked for");
    flip.buffer=flips_asked[flips_out&63].buffer;flip.arg=flips_asked[flips_out&63].arg;__atomic_add_fetch(&flips_out,1,5);
    uint64_t t=now(),n=settings[1]*REFRESH;if(next+n<t||!n)next=t;   /* 0: as soon as it is drawn */
    flip.due=next;next+=n;flip.pending=1;}
static uint32_t flips_waiting(void){return flips_in-flips_out+flip.pending;}
static void show(void){
    if(video.current>=0)__atomic_store_n(&video.labels[video.current],0,5);
    video.current=flip.buffer;video.flip_arg=flip.arg;video.flip_time=now();__atomic_add_fetch(&video.flips,1,5);flip.pending=0;gfx_frame++;}
/* runs one packet; 0: it has to wait */
static int packet(uint32_t q,Queue *u){
    Span *s=&u->stack[u->depth-1];uint64_t p=s->at;uint32_t h=D(p);
    if(h>>30==2){s->at+=4;return 1;}
    if(h>>30!=3)STOP("GPU: queue %d, %x is not a packet: %x",q,p,h);
    uint32_t op=h>>8&255,n=(h>>16&0x3fff)+1;uint64_t b=p+4;
    switch(op){
    case 0x10:if(n>1||D(b)>>16==0x6875)if(D(b)==0x68750776){if(flip.pending)return 0;ask_flip();}break;
    case 0x37:{uint32_t to=D(b)>>8&15;if(to!=2&&to!=5)STOP("GPU: WRITE_DATA to %d",to);if(D(b)>>16&1)STOP("GPU: WRITE_DATA to one address");
        uint64_t d=Q(b+4)&~UINT64_C(3);for(uint32_t i=0;i<n-3;++i)__atomic_store_n((uint32_t*)P(d+4*i),D(b+12+4*i),5);}break;
    case 0x47:fence((D(b+4)|(uint64_t)(D(b+8)&0xffff)<<32),D(b+8)>>29,Q(b+12));break;
    case 0x48:{uint32_t command=D(b+8)>>29;if(command==2)fence(D(b+4)|(uint64_t)(D(b+8)&0xffff)<<32,1,D(b+12));}break;
    case 0x49:fence(Q(b+8),D(b+4)>>29,Q(b+16));break;
    case 0x3c:{uint32_t w=D(b);if(!(w>>4&1))STOP("GPU: wait on register %x",D(b+4));uint64_t a=Q(b+4)&~UINT64_C(3);
        if(!holds(__atomic_load_n((uint32_t*)P(a),5)&D(b+16),w&7,D(b+12)))return 0;}break;
    case 0x3f:if(u->depth==8)STOP("GPU: command buffers too deep");s->at+=4+4*n;
        u->stack[u->depth++]=(Span){(D(b)&~3u)|(uint64_t)(D(b+4)&0xffff)<<32,((D(b)&~3u)|(uint64_t)(D(b+4)&0xffff)<<32)+4ull*(D(b+8)&0xfffff)};return 1;
    case 0x50:{uint32_t w=D(b),src=w>>29&3,dst=w>>20&3,z=D(b+20)&0x1fffff;uint64_t from=Q(b+4),to=Q(b+12);
        if(dst==1||src==1||(uint32_t)to==0x3022c)break;   /* the GPU's own small memory: nothing here reads it */
        if(src==2)for(uint32_t i=0;i+4<=z;i+=4)D(to+i)=D(b+4);else __builtin_memmove(P(to),P(from),z);}break;
    case 0x39:{uint64_t a=Q(b)&UINT64_C(0xfffffffffff8);uint32_t *v=P(a);if(D(b+4)>>29==6){__atomic_add_fetch(v,1,5);break;}   /* semaphore */
        uint32_t k=__atomic_load_n(v,5);while(k)if(__atomic_compare_exchange_n(v,&k,k-1,0,5,5))goto taken;return 0;taken:;}break;
    case 0x46:if((D(b)>>8&15)==1&&(D(b)&63)==0x38){static uint64_t pixels;uint64_t a=Q(b+4);for(int i=0;i<8;++i)Q(a+16*i)=pixels|UINT64_C(1)<<63;pixels+=0x2ffffff;}break;
    case 0x15:case 0x16:{static uint32_t told;if(!told++)LOG("GPU: compute work is not run (first in queue %d, at %x)",q,p);}break;
    case 0x59:if(!(D(b)>>31))return 0;break;   /* REWIND */
    case 0x11:case 0x12:case 0x13:case 0x1f:case 0x20:case 0x24:case 0x25:case 0x26:case 0x27:case 0x28:case 0x2a:case 0x2b:case 0x2c:case 0x2d:case 0x2f:
    case 0x35:case 0x38:case 0x40:case 0x42:case 0x43:case 0x58:case 0x68:case 0x69:case 0x76:case 0x78:case 0x79:case 0x84:case 0x85:case 0x86:break;
    default:STOP("GPU: packet %x in queue %d at %x",op,q,p);}
    s->at+=4+4*n;return 1;}
static int advance(uint32_t q){                /* as far as the queue goes; 1 if it moved */
    Queue *u=&queues[q];int moved=0;
    for(;;){
        while(u->depth&&u->stack[u->depth-1].at>=u->stack[u->depth-1].end)if(!--u->depth)__atomic_add_fetch(&u->done,1,5),wake(&u->done,-1);
        if(!u->depth){if(u->out==__atomic_load_n(&u->in,5))return moved;u->stack[0]=u->item[u->out&4095];
            if(!u->stack[0].at){                  /* what was drawn before this submission has not all been read yet */
                if((int32_t)(__atomic_load_n(&gfx.read,5)-(uint32_t)u->stack[0].end)<0)return moved;__atomic_add_fetch(&u->out,1,5);__atomic_add_fetch(&u->done,1,5);moved=1;continue;}
            u->depth=1;__atomic_add_fetch(&u->out,1,5);continue;}
        if(!packet(q,u))return moved;moved=1;}}
static void gpu_main(void){
    for(;;){uint32_t k=__atomic_load_n(&gpu_kick,5);int moved=0,waiting=0;
        for(uint32_t q=0;q<=__atomic_load_n(&computes,5);++q){moved|=advance(q);waiting|=queues[q].depth||queues[q].in!=queues[q].out;}
        uint64_t t=now();if(flip.pending&&t>=flip.due){show();moved=1;}
        if(moved)continue;
        int64_t ns=-1;if(waiting)ns=200000;if(flip.pending&&(ns<0||(int64_t)(flip.due-t)<ns))ns=flip.due-t;
        sleep_on(&gpu_kick,k,ns);}}
static void gpu_start(void){uint32_t z=0;if(!__atomic_compare_exchange_n(&gpu_started,&z,1,0,5,5))return;
    Thread *t=new_thread(0,(uint64_t)"GPU");t->entry=1;host_spawn((uint64_t)t);}
/* the program's requests */
F(gnm_ring){(void)c;static uint64_t at;static Lock l;lock(&l);if(!at)at=((uint64_t)halloc(0x20000+0x10000)+0xffff)&~UINT64_C(0xffff);unlock(&l);return at;}
F(gnm_map_queue){if((uint32_t)A0>6)return E32(0x80d17000);if((uint32_t)A1>7)return E32(0x80d17001);if(A2&255)return E32(0x80d17003);
    uint32_t n=computes+1;if(n>64)STOP("too many compute queues");compute[n].ring=A2;compute[n].size=A3;compute[n].read=A4;D(A4)=0;__atomic_store_n(&computes,n,5);
    LOG("GPU: compute queue %d at %x, %d words",n,A2,(uint32_t)A3);return n;}
F(gnm_allowed){(void)c;return 1;}
static uint64_t submit(uint32_t n,uint64_t at,uint64_t bytes){
    gpu_start();if(gfx.on&&n){lock(&queue_lock);Queue *u=&queues[0];u->item[u->in&4095]=(Span){0,__atomic_load_n(&gfx.written,5)};__atomic_add_fetch(&u->in,1,5);unlock(&queue_lock);}
    for(uint32_t i=0;i<n;++i){if(!D(bytes+4*i))return E32(0x80d11000);enqueue(0,Q(at+8*i),D(bytes+4*i)/4);}return 0;}
F(gnm_submit){return submit(A0,A1,A2);}
F(gnm_submit_workload){return submit(A1,A2,A3);}
static uint64_t submit_flip(uint32_t n,uint64_t at,uint64_t bytes,int buffer,uint64_t arg){
    if(!n)STOP("GPU: a flip without commands");
    uint64_t p=Q(at+8*(n-1))+D(bytes+4*(n-1))-256;if(D(p)!=0xc03e1000)STOP("GPU: the flip's packet is missing: %x",D(p));
    uint32_t o[7];for(int i=0;i<7;++i)o[i]=D(p+4*i);
    if(flips_in-__atomic_load_n(&flips_out,5)>=16)return E32(0x80d11081);
    flips_asked[flips_in&63].buffer=buffer;flips_asked[flips_in&63].arg=arg;__atomic_add_fetch(&flips_in,1,5);video.submitted=now();gfx_flip(buffer>=0?video.buffers[buffer]:0);
    uint32_t kind=o[1],rest=kind==0x68750777?0x39:kind==0x68750778?0x34:0x33;
    D(p)=0xc0033700;D(p+4)=0x500;Q(p+8)=(uint64_t)&video.labels[buffer];D(p+16)=1;
    D(p+20)=0xc0001000|rest<<16;D(p+24)=0x68750776;
    if(kind==0x68750778){D(p+236)=0xc0033700;D(p+240)=0x500;D(p+244)=o[2]&~3u;D(p+248)=o[3];D(p+252)=o[4];}
    else if(kind==0x68750781||kind==0x68750780){int label=kind==0x68750781;D(p+232)=0xc0044700;D(p+236)=(o[5]&63)+0x500+(o[6]&63)*0x1000;
        D(p+240)=label?o[2]&~3u:0;D(p+244)=label?(o[3]&0xffff)|0x22000000:0x1000000;D(p+248)=label?o[4]:0;D(p+252)=0;}
    else if(kind!=0x68750777)STOP("GPU: flip packet %x",kind);
    return submit(n,at,bytes);}
#define STACK_ARGUMENT(k) Q(c->gpr[4]+8+8*(k))
F(gnm_submit_flip){return submit_flip(A0,A1,A2,(int)STACK_ARGUMENT(0),STACK_ARGUMENT(2));}
F(gnm_submit_flip_workload){return submit_flip(A1,A2,A3,(int)STACK_ARGUMENT(1),STACK_ARGUMENT(3));}
static uint64_t dingdong(uint32_t q,uint32_t to){
    if(!q||q>computes)return 0;uint32_t from=compute[q].at;gpu_start();if(from==to)return 0;
    if(to<from){enqueue(q,compute[q].ring+4ull*from,compute[q].size-from);from=0;}
    enqueue(q,compute[q].ring+4ull*from,to-from);compute[q].at=to;return 0;}
F(gnm_dingdong){return dingdong(A0,A1);}
F(gnm_done){(void)c;                           /* returns once the GPU has finished the frame before: the program frees its memory */
    static uint32_t before;Queue *u=&queues[0];uint32_t v;while((int)(before-(v=__atomic_load_n(&u->done,5)))>0)sleep_on(&u->done,v,-1);
    before=u->in;return 0;}
