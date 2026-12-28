/* the archives' decoder alone, for test_lzma.py */
#include "x64rt.h"
#include "lzma.h"
__attribute__((export_name("decode"))) uint32_t decode(uint64_t p,uint64_t limit,uint64_t last){
    LzmaDec *d=(LzmaDec*)p;lzma_rest(d,limit);return d->dicPos==limit?0:(uint32_t)lzma_decode(d,limit,(const uint8_t*)last);}
