/* The same inputs, on the CPU (native.c) and in WebAssembly (wasm.c). */
#pragma once
#include <stdint.h>
#include <stddef.h>
typedef struct { uint64_t m, se; } St;     /* an x87 register: mantissa; sign and exponent */
typedef struct { uint64_t gpr[16]; uint32_t ymm[16][8]; uint64_t fs; uint32_t mxcsr, top, cw, sw; St st[8]; } Ctx;   /* gpr in encoding order: rax rcx rdx rbx rsp ... */
#define ARENA UINT64_C(0x10000000)
#define IMAGE UINT64_C(0x20000000)
#define ZONES 6
#define STRIDE 0x10000
#define ZONE_BYTES 0x2000
#define STACK (ARENA+ZONES*STRIDE)          /* 64 KiB; the part under test is its last 8 KiB */
#define STACK_BYTES 0x10000
#define STACK_TEST (STACK+STACK_BYTES-0x2000)
#define GUEST_RSP (STACK+STACK_BYTES-0x1008)
#define RETURN UINT64_C(0x0f000000)          /* the return address of the function under test, on both sides */
#define CASES 28
typedef struct { uint32_t fn, n; uint64_t cycles, exact, canon; } Record;   /* one completed case */
static inline uint64_t rnd(uint64_t *s){uint64_t x=*s;x^=x<<13;x^=x>>7;x^=x<<17;return *s=x;}
static inline uint32_t word(uint64_t *s,int kind){
    uint64_t r=rnd(s);
    if(kind==1||(kind==2&&(r&1)))return (uint32_t)(r>>40)&31;
    union{float f;uint32_t u;}v;v.f=(float)((int32_t)((uint32_t)(r>>20)&0xfffff)-0x80000)/52428.8f;return v.u;
}
static void setup(uint32_t fn,uint32_t n,Ctx *c){
    uint64_t s=(((uint64_t)fn<<8)|n)*UINT64_C(0x9e3779b97f4a7c15)+1;int kind=n/7,pointers=n%7;
    for(int z=0;z<=ZONES;++z){
        uint32_t *p=(uint32_t*)(uintptr_t)(z<ZONES?ARENA+(uint64_t)z*STRIDE:STACK_TEST);
        for(int i=0;i<ZONE_BYTES/4;i+=2){
            if(kind==3&&!(rnd(&s)&1)){p[i]=(uint32_t)(ARENA+(rnd(&s)%ZONES)*STRIDE+0x800+(rnd(&s)&0x7f0));p[i+1]=0;}
            else{p[i]=word(&s,kind);p[i+1]=word(&s,kind);}
        }
    }
    static const uint8_t args[6]={7,6,2,1,8,9};
    for(int i=0;i<16;++i){c->gpr[i]=i+1;for(int j=0;j<8;++j)c->ymm[i][j]=word(&s,0);}
    for(int i=0;i<6;++i)c->gpr[args[i]]=i<pointers?ARENA+(uint64_t)i*STRIDE+0x1000:rnd(&s)&63;
    c->gpr[4]=GUEST_RSP;c->fs=0;c->mxcsr=0x1f80;c->cw=0x37f;c->top=c->sw=0;*(uint64_t*)(uintptr_t)GUEST_RSP=RETURN;
}
/* exact: the bits. canon: the same with every NaN alike (its sign and payload are free in WebAssembly). */
static void digest(Record *r,const Ctx *c){
    uint64_t a=1,b=1;*(uint64_t*)(uintptr_t)GUEST_RSP=0;
    for(int z=0;z<=ZONES;++z){
        const uint32_t *p=(const uint32_t*)(uintptr_t)(z<ZONES?ARENA+(uint64_t)z*STRIDE:STACK_TEST);
        for(int i=0;i<ZONE_BYTES/4;++i){uint32_t v=p[i];a=(a^v)*UINT64_C(0x100000001b3);a^=a>>29;
            if((v&0x7fffffff)>0x7f800000)v=0x7fc00000;b=(b^v)*UINT64_C(0x100000001b3);b^=b>>29;}
    }
    const uint32_t *g=(const uint32_t*)c;     /* and the registers */
    for(int i=0;i<32+16*8;++i){uint32_t v=g[i];a=(a^v)*UINT64_C(0x100000001b3);a^=a>>29;
        if(i>=32&&(v&0x7fffffff)>0x7f800000)v=0x7fc00000;b=(b^v)*UINT64_C(0x100000001b3);b^=b>>29;}
    r->exact=a;r->canon=b;
}
