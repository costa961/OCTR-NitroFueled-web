/* the one recursive lock of src/runtime_ajm.c */
#pragma once
typedef struct { int unused; } pthread_mutex_t;
#define PTHREAD_RECURSIVE_MUTEX_INITIALIZER_NP {0}
int pthread_mutex_lock(pthread_mutex_t *);
int pthread_mutex_unlock(pthread_mutex_t *);
