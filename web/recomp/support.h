/* What the translated code calls that is not one WebAssembly operation. Included by wasm.c and boot.c. */
#pragma once
static uint32_t g_lock;
int cas128(uint64_t a,uint64_t *e,const uint64_t *d){
    while(__atomic_exchange_n(&g_lock,1,5)){}
    uint64_t x=LD64(a),y=LD64(a+8);int ok=x==e[0]&&y==e[1];if(ok){ST64(a,d[0]);ST64(a+8,d[1]);}else{e[0]=x;e[1]=y;}
    __atomic_store_n(&g_lock,0,5);return ok;
}
static uint32_t half_up(uint32_t h){uint32_t s=(h&0x8000)<<16,e=h>>10&31,m=h&1023;
    if(e==31)return s|0x7f800000|(m?m<<13|0x400000:0);if(e)return s|(e+112)<<23|m<<13;if(!m)return s;
    int k=__builtin_clz(m)-21;return s|(113-k)<<23|(m<<k&1023)<<13;}
static uint32_t half_down(uint32_t f,int mode){uint32_t s=f>>16&0x8000,a=f&0x7fffffff;if(mode&4)mode=0;mode&=3;
    if(a>0x7f800000)return s|0x7e00|(a>>13&1023);if(a==0x7f800000)return s|0x7c00;
    int e=(int)(a>>23)-112;uint32_t m=(a&0x7fffff)|(a>>23?0x800000:0),sh=13,h;
    if(e<=0){sh=14-e;if(sh>31)sh=31;h=m>>sh;}else h=((uint32_t)e<<10)+((m&0x7fffff)>>13);
    uint32_t rest=m&((1u<<sh)-1),mid=1u<<(sh-1);
    if(mode==0?rest>mid||(rest==mid&&(h&1)):mode==1?s&&rest:mode==2?!s&&rest:0)h++;
    if(h>=0x7c00)h=mode==3||(mode==1&&!s)||(mode==2&&s)?0x7bff:0x7c00;return s|h;}
V cvtph2ps(V a){uint16_t h[8];uint32_t r[4];wasm_v128_store(h,a);for(int i=0;i<4;++i)r[i]=half_up(h[i]);return wasm_v128_load(r);}
V cvtps2ph(V a,int mode){uint32_t f[4];uint16_t r[8]={0};wasm_v128_store(f,a);for(int i=0;i<4;++i)r[i]=half_down(f[i],mode);return wasm_v128_load(r);}
#include "x87.h"
/* what clang calls for 128-bit integers (compiler-rt is not linked) */
typedef unsigned __int128 U; typedef __int128 S;
#define MAKE(h,l) (((U)(h)<<64)|(l))
U __multi3(U a,U b){
    uint64_t x=a,y=b,x0=(uint32_t)x,x1=x>>32,y0=(uint32_t)y,y1=y>>32,p=x0*y0,q=x1*y0+(p>>32),r=x0*y1+(uint32_t)q;
    return MAKE(x1*y1+(q>>32)+(r>>32)+(uint64_t)(a>>64)*y+x*(uint64_t)(b>>64),r<<32|(uint32_t)p);
}
U __ashlti3(U a,int n){uint64_t l=a,h=a>>64;return n>63?MAKE(l<<(n&63),0):n?MAKE(h<<n|l>>(64-n),l<<n):a;}
U __lshrti3(U a,int n){uint64_t l=a,h=a>>64;return n>63?(U)(h>>(n&63)):n?MAKE(h>>n,l>>n|h<<(64-n)):a;}
S __ashrti3(S a,int n){uint64_t l=a;int64_t h=a>>64;return n>63?MAKE(h>>63,(uint64_t)(h>>(n&63))):n?MAKE((uint64_t)(h>>n),l>>n|(uint64_t)h<<(64-n)):a;}
static U divide(U a,U b,U *rem){
    if(!(uint64_t)(a>>64)&&!(uint64_t)(b>>64)){*rem=(uint64_t)a%(uint64_t)b;return (uint64_t)a/(uint64_t)b;}
    uint64_t n[2]={(uint64_t)a,(uint64_t)(a>>64)},q[2]={0,0};U r=0;
    for(int i=127;i>=0;--i){r=r<<1|(n[i>>6]>>(i&63)&1);if(r>=b){r-=b;q[i>>6]|=(uint64_t)1<<(i&63);}}
    *rem=r;return MAKE(q[1],q[0]);
}
U __udivti3(U a,U b){U r;return divide(a,b,&r);}
U __umodti3(U a,U b){U r;divide(a,b,&r);return r;}
S __divti3(S a,S b){U r,q=divide(a<0?-(U)a:(U)a,b<0?-(U)b:(U)b,&r);return (a<0)!=(b<0)?-(S)q:(S)q;}
S __modti3(S a,S b){U r;divide(a<0?-(U)a:(U)a,b<0?-(U)b:(U)b,&r);return a<0?-(S)r:(S)r;}
