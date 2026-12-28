/* Our own test program for the translator (no game code). Compiled for the PS4's CPU (btver2). */
#define __MM_MALLOC_H /* it wants stdlib.h, which this program does not have */
#include <immintrin.h>
#include <stdint.h>
#define F __attribute__((noinline,visibility("default")))
F void mat4(float *o,const float *a,const float *b){for(int i=0;i<4;i++)for(int j=0;j<4;j++){float s=0;for(int k=0;k<4;k++)s+=a[i*4+k]*b[k*4+j];o[i*4+j]=s;}}
F float dot(const float *a,const float *b,int n){float s=0;for(int i=0;i<n;i++)s+=a[i]*b[i];return s;}
F void saxpy(float *a,const float *b,int n,float k){for(int i=0;i<n;i++)a[i]+=k*b[i];}
F uint32_t crc(const uint8_t *p,int n){uint32_t c=~0u;for(int i=0;i<n;i++){c^=p[i];for(int k=0;k<8;k++)c=c>>1^(0xedb88320u&-(c&1));}return ~c;}
F uint64_t mix(uint64_t a,uint64_t b){for(int i=0;i<9;i++){a=(a<<13|a>>51)*0x9e3779b97f4a7c15ull;b^=a>>7;a+=b*b;}return a^b;}
F void sort(int *a,int n){for(int i=1;i<n;i++){int v=a[i],j=i-1;while(j>=0&&a[j]>v){a[j+1]=a[j];j--;}a[j+1]=v;}}
F int64_t divs(int64_t a,int64_t b,int32_t c){return a/(b|1)+a%(b|1)+(int32_t)a/(c|1);}
F void convert(int *o,const float *a,double *d,int n){for(int i=0;i<n;i++){o[i]=(int)(a[i]*3.7f);d[i&15]=a[i]+o[i]*0.5;}}
F void bytes(uint8_t *o,const uint8_t *a,const uint8_t *b,int n){for(int i=0;i<n;i++)o[i]=(a[i]*3+b[i]*5+4)>>3;}
F __m256 wide(__m256 a,__m256 b){__m256 m=_mm256_cmp_ps(a,b,_CMP_LT_OQ);return _mm256_blendv_ps(_mm256_add_ps(a,b),_mm256_permute2f128_ps(a,b,0x21),m);}
F __m128 mixv(__m128 a,__m128 b){a=_mm_insert_ps(a,b,0x9a);b=_mm_dp_ps(a,b,0x7f);return _mm_add_ps(_mm_shuffle_ps(a,b,0x1b),_mm_sqrt_ps(_mm_andnot_ps(_mm_set1_ps(-0.f),b)));}
F __m128i ints(__m128i a,__m128i b,int n){for(int i=0;i<n;i++){a=_mm_add_epi32(_mm_mullo_epi32(a,b),_mm_shuffle_epi8(b,a));b=_mm_alignr_epi8(a,_mm_srli_epi32(b,3),5);b=_mm_packus_epi16(b,a);}return _mm_xor_si128(a,b);}
/* calls, function pointers, jump tables, atomics, strings */
#define H __attribute__((noinline)) static
H int fib(int n){return n<2?n:fib(n-1)+fib(n-2);}
H int op_add(int a,int b){return a+b;} H int op_mul(int a,int b){return a*b;} H int op_xor(int a,int b){return a^(b<<3);}
static int(*const volatile ops[])(int,int)={op_add,op_mul,op_xor,op_add};
F int calls(int a,int b){return fib(a&15)+ops[b&3](a,b)*3;}
F int choose(int k,int a,int b){switch(k&15){case 0:return a+b;case 1:return a*b;case 2:return a-b;case 3:return a^b;case 4:return a<<(b&7);
  case 5:return fib(a&7);case 6:return a|b;case 7:return ~a;case 8:return a/((b&7)+1);case 9:return a%((b&7)+1);case 11:return b*7;default:return ops[a&3](b,k);}}
F uint32_t atomics(uint32_t*p,uint64_t*q,uint32_t v){uint32_t r=__atomic_fetch_add(p,v,5);__atomic_sub_fetch(p,3,5);r+=__atomic_exchange_n(p+1,v,5);
  uint64_t e=*q;r+=__atomic_compare_exchange_n(q,&e,v*5ull,0,5,5);e=1;r+=__atomic_compare_exchange_n(q,&e,9,0,5,5)+(uint32_t)e;
  if(__atomic_sub_fetch(p+2,1,5)==0)r++;if(__atomic_fetch_or(p+3,16,5)&16)r+=7;return r;}
F void strings(uint8_t*d,const uint8_t*s,uint64_t n){n&=63;uint8_t*e=d+128;uint64_t m=n;__asm__ volatile("rep movsb":"+D"(d),"+S"(s),"+c"(m)::"memory");
  m=n;__asm__ volatile("rep stosl":"+D"(e),"+c"(m):"a"(0x1234567):"memory");}
F __m256 halves(__m128i*o,__m256 a){__m128i h=_mm256_cvtps_ph(a,0);*o=h;return _mm256_cvtph_ps(h);}
F __m128i sad(__m128i a,__m128i b){return _mm_add_epi16(_mm_sad_epu8(a,b),_mm_maddubs_epi16(a,b));}
F __m128i widen(__m128i a,__m128i b){return _mm_add_epi64(_mm_sign_epi32(a,b),_mm_add_epi64(_mm_cvtepu8_epi64(a),_mm_cvtepi16_epi64(b)));}
F uint64_t narrow(uint64_t a,uint8_t b,uint16_t w){uint64_t x=a;__asm__("mulb %1":"+a"(x):"q"(b):"cc");uint64_t y=x&0xfff;b|=16;
  __asm__("divb %1":"+a"(y):"q"(b):"cc");uint64_t p=a,q=a>>16;__asm__("imulw %2":"+a"(p),"+d"(q):"r"(w):"cc");q&=7;w|=8;
  __asm__("divw %2":"+a"(p),"+d"(q):"r"(w):"cc");return x^y<<8^p<<16^q<<24;}
F __m128i widen_memory(const uint8_t*p,const uint16_t*w,const int*d){__m128i a,b,c,e;__asm__("vpmovzxbq %1,%0":"=x"(a):"m"(*(const uint16_t*)p));
  __asm__("vpmovzxwq %1,%0":"=x"(b):"m"(*(const uint64_t*)w));__asm__("vpmovzxbd %1,%0":"=x"(c):"m"(*d));__asm__("vpmovsxbq %1,%0":"=x"(e):"m"(w[9]));
  return _mm_add_epi64(_mm_add_epi64(a,b),_mm_xor_si128(c,e));}
/* the x87 unit: every result is stored, as 80, 64 and 32 bits and as integers */
#define N87 24
#define PUT(v) (*(long double*)o=(v),o+=2)
static long double wild(uint64_t m,uint32_t e){union{struct{uint64_t m;uint16_t e;}s;long double v;}u;u.v=0;
  static const uint16_t es[8]={0x3fff,0x4005,0xbffe,0x403e,0,0x7ffe,0xc03d,0x3c01};u.s.e=es[e&7]+(e&7?0:(e>>3&3));
  if(m>>7&1)m=1ull<<(m>>20&63)|(m>>9&1); /* few bits: sums and products that fall halfway between two results */
  u.s.m=u.s.e?m|1ull<<63:m>>1;return u.v;}
F void x87_arithmetic(uint64_t*o,const uint64_t*a,uint32_t e){for(int k=0;k<N87;k++){long double x=wild(a[k]*0x9e3779b97f4a7c15ull,e+k),y=wild(a[k+12]*0xc2b2ae3d27d4eb4full,(e>>2)+3*k);
  PUT(x+y);PUT(x-y);PUT(x*y);PUT(x/y);PUT(x*x-y*y);}}
F void x87_convert(uint64_t*o,const uint64_t*a,uint32_t e){for(int k=0;k<N87;k++){long double x=wild(a[k]*0x9e3779b97f4a7c15ull,e+k);
  *(double*)o++=(double)x;*(float*)o++=(float)x;*o++=(int64_t)x;*o++=(int32_t)x;*o++=(int16_t)x;PUT((long double)(int64_t)a[k]);PUT((long double)a[k]);
  PUT((long double)((const float*)a)[k]);PUT((long double)((const double*)a)[k]*x);}}
F void x87_functions(uint64_t*o,const uint64_t*a,uint32_t e){for(int k=0;k<N87;k++){long double x=wild(a[k]*0x9e3779b97f4a7c15ull,e+k),y=wild(a[k+9]*0xc2b2ae3d27d4eb4full,(e>>2)+5*k),r,s;
  long double p=x<0?-x:x;__asm__("fsqrt":"=t"(r):"0"(p));PUT(r);__asm__("frndint":"=t"(r):"0"(x));PUT(r);__asm__("fscale":"=t"(r):"0"(x),"u"(y));PUT(r);
  if(x!=0){__asm__("fxtract":"=t"(r),"=u"(s):"0"(x));PUT(r);PUT(s);}uint16_t w;
  r=x;do{__asm__("fprem;fnstsw %1":"+t"(r),"=a"(w):"u"(y):"cc");}while(w&0x400);PUT(r);*o++=w&0x4700;r=x;do{__asm__("fprem1;fnstsw %1":"+t"(r),"=a"(w):"u"(y):"cc");}while(w&0x400);PUT(r);*o++=w&0x4700;
  *o++=(x<y)|(x==y)<<1|(x>=y)<<2|(x!=x)<<3;__asm__("fxam;fnstsw %0":"=a"(w):"t"(x));*o++=w&0x4700;}}
F void x87_rounding(uint64_t*o,const uint64_t*a,uint32_t e){uint16_t old;__asm__("fnstcw %0":"=m"(old));for(int k=0;k<N87;k++){uint16_t cw=(old&~0xf00)|(k&3)<<10|(k%3==0?0x300:k%3==1?0x200:0);
  long double x=wild(a[k]*0x9e3779b97f4a7c15ull,e+k),y=wild(a[k+7]*0xc2b2ae3d27d4eb4full,e>>3),r;__asm__ volatile("fldcw %0"::"m"(cw));
  __asm__ volatile("faddp":"=t"(r):"0"(x),"u"(y):"st(1)");PUT(r);__asm__ volatile("fdivp":"=t"(r):"0"(x),"u"(y):"st(1)");PUT(r);__asm__ volatile("fsubrp":"=t"(r):"0"(x),"u"(y):"st(1)");PUT(r);
  __asm__ volatile("frndint":"=t"(r):"0"(x));PUT(r);__asm__ volatile("fstl %0;fstps %1":"=m"(*(double*)o),"=m"(*(float*)(o+1)):"t"(y):"st");o+=2;__asm__ volatile("fldcw %0"::"m"(old));}}
/* SSE4.2 strings, AES, carry-less product, smallest word, instructions without the VEX prefix */
#define STR(m) {int i,f;__asm__("vpcmpestri %4,%3,%2;lahf;movzbl %%ah,%%eax;seto %%dl;movzbl %%dl,%%edx":"=c"(i),"=a"(f),"+x"(x):"x"(y),"i"(m),"1"(la),"d"(lb):"cc");\
  r=r*31+i*64+(f&0xc1);__asm__("vpcmpistri %4,%3,%2;lahf;movzbl %%ah,%%eax":"=c"(i),"=a"(f):"x"(x),"x"(y),"i"(m):"cc");r=r*31+i*64+(f&0xc1);\
  t=_mm_xor_si128(_mm_slli_epi32(t,1),_mm_cmpestrm(x,la,y,lb,m));t=_mm_add_epi8(t,_mm_cmpistrm(x,y,m));}
F uint64_t string_compare(__m128i*o,__m128i a,__m128i b,int la,int lb){uint64_t r=0;__m128i t=a,x=_mm_and_si128(a,_mm_set1_epi8(3)),y=_mm_and_si128(b,_mm_set1_epi8(3));la-=20;lb-=20;
  STR(0) STR(1) STR(2) STR(4) STR(5) STR(6) STR(8) STR(9) STR(0x0c) STR(0x0d) STR(0x18) STR(0x38) STR(0x40) STR(0x44) STR(0x49) STR(0x7a) STR(0x5d) *o=t;return r;}
F __m128i crypt(__m128i a,__m128i k,__m128i*o){for(int i=0;i<3;i++){a=_mm_aesenc_si128(a,k);k=_mm_xor_si128(k,_mm_aeskeygenassist_si128(a,0x1b));a=_mm_aesenclast_si128(a,k);
  a=_mm_aesdec_si128(a,_mm_aesimc_si128(k));a=_mm_aesdeclast_si128(a,k);k=_mm_xor_si128(k,_mm_clmulepi64_si128(a,k,0x10));k=_mm_xor_si128(k,_mm_clmulepi64_si128(a,k,0x01));}
  *o=_mm_minpos_epu16(k);return a;}
F uint64_t legacy(__m256*o,__m256 a,__m256 b,const double*d,int n){uint64_t r,s;__asm__(".byte 0xf2,0x0f,0x58,0x03;.byte 0xf3,0x0f,0x51,0xc9;.byte 0xf3,0x0f,0x10,0xc1;.byte 0xf2,0x0f,0x10,0xc8;"
  ".byte 0xf3,0x0f,0x2a,0xc9;.byte 0x66,0x0f,0x56,0xc1;.byte 0xf2,0x48,0x0f,0x2c,0xc0;.byte 0x66,0x48,0x0f,0x7e,0xca":"+Yz"(a),"=a"(r),"=d"(s):"b"(d),"c"(n));
  o[0]=a;o[1]=b;return r^s;}
