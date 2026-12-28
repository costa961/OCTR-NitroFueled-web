/* libSceAjm: the native port's own service (src/runtime_ajm.c, ATRAC9 by LibAtrac9), called from the translated code. */
#include "../../src/runtime_ajm.c"
#include <stdarg.h>
#include "harness.h"
#undef STOP
uintptr_t runtime_lookup(const RuntimeExport *t,size_t n,const char *s){(void)t;(void)n;(void)s;return 0;}   /* the adapters below call by name */
extern _Noreturn void ajm_stop(const char *);
extern void *host_alloc(uint64_t);
extern void host_lock(int);
/* the lock is recursive only in name: no service calls another one while holding it */
int pthread_mutex_lock(pthread_mutex_t *m){(void)m;host_lock(1);return 0;}
int pthread_mutex_unlock(pthread_mutex_t *m){(void)m;host_lock(0);return 0;}
char *getenv(const char *n){(void)n;return 0;}
int printf(const char *f,...){(void)f;return 0;}
int puts(const char *f){(void)f;return 0;}
int fprintf(FILE *o,const char *f,...){(void)o;(void)f;return 0;}
_Noreturn void exit(int n){(void)n;ajm_stop("a sound codec that is not written yet (only ATRAC9 is)");}
#define MATH(n,p,a) extern double host_##n p __attribute__((import_module("env"),import_name(#n))); double n p {return host_##n a;}
MATH(log2,(double x),(x)) MATH(sin,(double x),(x)) MATH(cos,(double x),(x)) MATH(pow,(double x,double y),(x,y)) double exp2(double x){return host_pow(2,x);}
/* blocks of a power of two, reused: every caller holds the lock above */
static void *spare[48];
void *malloc(size_t n){int k=5;while(((size_t)1<<k)<n+16)++k;void **p=spare[k];if(p)spare[k]=*p;else p=host_alloc((size_t)1<<k);*(uint64_t*)p=k;return (char*)p+16;}
void free(void *q){if(!q)return;void **p=(void**)((char*)q-16);int k=*(int*)p;*p=spare[k];spare[k]=p;}
void *calloc(size_t a,size_t b){void *p=malloc(a*b);memset(p,0,a*b);return p;}
#define G(k) c->gpr[k]
#define ON(k) *(uint64_t*)(c->gpr[4]+8+8*(k))
#define X(n) uint64_t ajm_##n(Ctx *c)
X(initialize_){return (uint32_t)ajm_initialize(G(7),(uint32_t*)G(6));}
X(finalize_){return (uint32_t)ajm_finalize(G(7));}
X(register_){return (uint32_t)ajm_module_register(G(7),G(6),G(2));}
X(unregister_){return (uint32_t)ajm_module_unregister(G(7),G(6));}
X(create_){return (uint32_t)ajm_instance_create(G(7),G(6),G(2),(uint32_t*)G(1));}
X(destroy_){return (uint32_t)ajm_instance_destroy(G(7),G(6));}
X(control_){return (uint64_t)job_control((void*)G(7),G(6),G(2),(void*)G(1),G(8),(void*)G(9),ON(0),(void*)ON(1));}
X(run_){return (uint64_t)job_run((void*)G(7),G(6),G(2),(void*)G(1),G(8),(void*)G(9),ON(0),(void*)ON(1),ON(2),(void*)ON(3));}
X(start_){return (uint32_t)ajm_batch_start(G(7),(void*)G(6),G(2),G(1),(BatchError*)G(8),(uint32_t*)G(9));}
X(wait_){return (uint32_t)ajm_batch_wait(G(7),G(6),G(2),(BatchError*)G(1));}
X(cancel_){return (uint32_t)ajm_batch_cancel(G(7),G(6));}
X(dump_){(void)c;return 0;}
