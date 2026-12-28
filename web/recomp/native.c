/* Runs the original functions on this CPU (Linux x86-64; spike.py runs it in a container).
 * native image.bin K N records.bin        -> a Record per case that ran to its return, functions K, K+N, ...
 * native image.bin plan.bin times.bin     -> times the {function, case, iterations} of plan.bin */
#define _GNU_SOURCE
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <time.h>
#include <ucontext.h>
#include <x86intrin.h>
#include "harness.h"
#include "offsets.h"
Ctx g_in,g_out; uint64_t g_fn,g_host; volatile sig_atomic_t g_running;
int enter(void);
#define VS(op) op(0) op(1) op(2) op(3) op(4) op(5) op(6) op(7) op(8) op(9) op(10) op(11) op(12) op(13) op(14) op(15)
#define VL(n) "vmovups g_in+128+32*" #n "(%rip),%ymm" #n "\n"
#define VX(n) "vmovups %ymm" #n ",g_out+128+32*" #n "(%rip)\n"
#define GP(X) X(0,rax) X(1,rcx) X(2,rdx) X(3,rbx) X(5,rbp) X(6,rsi) X(7,rdi) X(8,r8) X(9,r9) X(10,r10) X(11,r11) X(12,r12) X(13,r13) X(14,r14) X(15,r15)
#define GL(n,r) "movq g_in+8*" #n "(%rip),%" #r "\n"
#define GX(n,r) "movq %" #r ",g_out+8*" #n "(%rip)\n"
__asm__(".text\n.globl enter\nenter:\npush %rbx\npush %rbp\npush %r12\npush %r13\npush %r14\npush %r15\n"
 "movq %rsp,g_host(%rip)\n" VS(VL) GP(GL) "movq g_in+32(%rip),%rsp\njmp *g_fn(%rip)\n"
 ".globl enter_ok\nenter_ok:\n" "movq %rsp,g_out+32(%rip)\nmovq g_host(%rip),%rsp\n" GP(GX) VS(VX) "mov $1,%eax\njmp 1f\n"
 ".globl enter_bad\nenter_bad:\nmovq g_host(%rip),%rsp\nxor %eax,%eax\n"
 "1: vzeroupper\n" "pop %r15\npop %r14\npop %r13\npop %r12\npop %rbp\npop %rbx\nret\n.globl just_ret\njust_ret:\nret\n");
extern char enter_ok[],enter_bad[];
static volatile uint64_t g_serial; static volatile sig_atomic_t g_hung;
static void leave(void *u){((ucontext_t*)u)->uc_mcontext.gregs[REG_RIP]=(greg_t)enter_bad;}
static void fault(int sig,siginfo_t *i,void *u){(void)i;if(!g_running){signal(sig,SIG_DFL);return;}leave(u);}
static void tick(int sig,siginfo_t *i,void *u){   /* a function that does not return: leave it after 5-10 ms */
    static uint64_t last;(void)sig;(void)i;uint64_t ip=((ucontext_t*)u)->uc_mcontext.gregs[REG_RIP];
    if(g_running&&last==g_serial&&ip>=IMAGE&&ip<IMAGE+0x10000000){leave(u);g_hung=1;}
    last=g_serial;
}
static void on(int sig,void(*f)(int,siginfo_t*,void*)){
    struct sigaction a;memset(&a,0,sizeof a);a.sa_sigaction=f;a.sa_flags=SA_SIGINFO|SA_ONSTACK|SA_NODEFER;sigaction(sig,&a,NULL);}
static void map(uint64_t at,size_t n){
    if(mmap((void*)at,n,PROT_READ|PROT_WRITE,MAP_PRIVATE|MAP_ANONYMOUS|MAP_FIXED_NOREPLACE,-1,0)!=(void*)at){perror("mmap");exit(2);}}
static double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec+t.tv_nsec*1e-9;}
static int call(void){
    *(uint64_t*)(uintptr_t)GUEST_RSP=RETURN;g_serial++;g_running=1;int ok=enter();g_running=0;return ok;
}
static void *slurp(const char *p,size_t *n){FILE *f=fopen(p,"rb");if(!f){perror(p);exit(2);}fseek(f,0,SEEK_END);*n=ftell(f);rewind(f);
    void *b=malloc(*n);if(fread(b,1,*n,f)!=*n)exit(2);fclose(f);return b;}
int main(int argc,char **argv){
    size_t n;void *img=slurp(argv[1],&n);
    map(IMAGE,n);memcpy((void*)IMAGE,img,n);mprotect((void*)IMAGE,n,PROT_READ|PROT_EXEC);
    for(int z=0;z<=ZONES;++z)map(ARENA+(uint64_t)z*STRIDE,z<ZONES?ZONE_BYTES:STACK_BYTES);
    static const uint8_t jump[6]={0xff,0x25,0,0,0,0};uint64_t ok_at=(uint64_t)enter_ok;   /* jmp *0(%rip) */
    map(RETURN,4096);memcpy((void*)RETURN,jump,6);memcpy((void*)(RETURN+6),&ok_at,8);mprotect((void*)RETURN,4096,PROT_READ|PROT_EXEC);
    static char alt[1<<16];stack_t st={.ss_sp=alt,.ss_size=sizeof alt};sigaltstack(&st,NULL);
    on(SIGSEGV,fault);on(SIGBUS,fault);on(SIGFPE,fault);on(SIGILL,fault);on(SIGTRAP,fault);on(SIGALRM,tick);
    FILE *o=fopen(argv[argc-1],"wb");
    if(argc==5){
        struct itimerval tv={{0,5000},{0,5000}};setitimer(ITIMER_REAL,&tv,NULL);
        uint32_t step=atoi(argv[3]);
        for(uint32_t f=atoi(argv[2]);f<NFUNCS;f+=step){int hung=0;
            for(uint32_t k=0;k<CASES&&hung<2;++k){
                static Record r;r.fn=f;r.n=k;setup(f,k,&g_in);g_fn=IMAGE+offsets[f];g_hung=0;
                unsigned aux;uint64_t t=__rdtscp(&aux);int ok=call();r.cycles=__rdtscp(&aux)-t;hung+=g_hung;
                if(ok){digest(&r,&g_out);fwrite(&r,sizeof r,1,o);}}}
    }else{
        size_t m;uint32_t (*plan)[3]=slurp(argv[2],&m);
        extern char just_ret[];
        for(size_t i=0;i<m/12;++i){double best[2]={1e9,1e9};Record r={0};double fine=1;
            for(int rep=0;rep<5;++rep)for(int real=0;real<2;++real){
                setup(plan[i][0],plan[i][1],&g_in);g_fn=real?IMAGE+offsets[plan[i][0]]:(uint64_t)just_ret;
                double a=now();for(uint32_t k=0;k<plan[i][2];++k)if(!call()){fine=0;break;}
                double t=now()-a;if(t<best[real])best[real]=t;}
            digest(&r,&g_out);double rec[4]={(best[1]-best[0])*1e9/plan[i][2],fine,0,0};memcpy(rec+2,&r.exact,8);memcpy(rec+3,&r.canon,8);
            fwrite(rec,sizeof rec,1,o);}
    }
    fclose(o);return 0;
}
