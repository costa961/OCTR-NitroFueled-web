/* The WebAssembly side of the harness, driven by run.mjs. */
#include "x64rt.h"
#include "table.h"
#define EXPORT(n) __attribute__((export_name(#n)))
static Record g_rec; static Ctx g_in,g_ctx; static void nothing(Ctx *c){__asm__ volatile(""::"r"(c):"memory");}
#define SLOTS (1u<<20)
static uint32_t slots[SLOTS];                      /* address -> index in the table + 1 */
static uint32_t slot(uint32_t a){return (a*2654435761u)>>12;}
EXPORT(init) void init(void){for(uint32_t i=0;i<NFUNCS;++i){uint32_t k=slot(offsets[i]);while(slots[k])k=(k+1)%SLOTS;slots[k]=i+1;}}
void icall(Ctx *c,uint64_t a){
    if(a-IMAGE<UINT32_MAX){uint32_t o=a-IMAGE,k=slot(o);
        for(;slots[k];k=(k+1)%SLOTS)if(offsets[slots[k]-1]==o){wasm_funcs[slots[k]-1](c);return;}}
    trap(c,a);
}
void trap(Ctx *c,uint64_t a){(void)c;(void)a;__builtin_trap();}
uint64_t guest_tsc(void){static uint64_t t;return t+=1000;}
void guest_cpuid(uint32_t l,uint32_t s,uint32_t *r){(void)l;(void)s;r[0]=r[1]=r[2]=r[3]=0;}
#include "support.h"
EXPORT(rec) Record *rec(void){return &g_rec;}
EXPORT(one) void one(uint32_t f,uint32_t k){setup(f,k,&g_in);g_ctx=g_in;wasm_funcs[f](&g_ctx);digest(&g_rec,&g_ctx);}
EXPORT(prepare) void prepare(uint32_t f,uint32_t k){setup(f,k,&g_in);}
EXPORT(loop) void loop(uint32_t f,uint32_t n,uint32_t real){
    void (*volatile fn)(Ctx*)=real?wasm_funcs[f]:nothing;while(n--){g_ctx=g_in;fn(&g_ctx);}}
EXPORT(finish) void finish(void){digest(&g_rec,&g_ctx);}
