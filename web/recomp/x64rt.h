/* x86-64 semantics for the translated C (WebAssembly SIMD). See translate.py. */
#pragma once
#include <stdint.h>
#include <wasm_simd128.h>
#include "harness.h"
typedef uint8_t U8; typedef uint16_t U16; typedef uint32_t U32; typedef uint64_t U64; typedef unsigned __int128 U128;
typedef int8_t S8; typedef int16_t S16; typedef int32_t S32; typedef int64_t S64; typedef __int128 S128;
typedef v128_t V;
#define I static inline __attribute__((always_inline))
#define ZERO wasm_i64x2_const(0,0)
#define P(a) ((void*)(uintptr_t)(a))
#define MEM(n) I U##n LD##n(uint64_t a){U##n v;__builtin_memcpy(&v,P(a),n/8);return v;} I void ST##n(uint64_t a,U##n v){__builtin_memcpy(P(a),&v,n/8);}
MEM(8) MEM(16) MEM(32) MEM(64)
I V LDV16(uint64_t a){return wasm_v128_load(P(a));}
I V LDV8(uint64_t a){return wasm_v128_load64_zero(P(a));}
I V LDV4(uint64_t a){return wasm_v128_load32_zero(P(a));}
I V LDV2(uint64_t a){return wasm_i32x4_make(LD16(a),0,0,0);}
I void STV16(uint64_t a,V v){wasm_v128_store(P(a),v);}
I void STV8(uint64_t a,V v){wasm_v128_store64_lane(P(a),v,0);}
I void STV4(uint64_t a,V v){wasm_v128_store32_lane(P(a),v,0);}
#define PAR(r) (!(__builtin_popcount((uint8_t)(r))&1))
#define S8_SAR(a,c) ((U8)((S8)(a)>>(c)))
#define S16_SAR(a,c) ((U16)((S16)(a)>>(c)))
#define S32_SAR(a,c) ((U32)((S32)(a)>>(c)))
#define S64_SAR(a,c) ((U64)((S64)(a)>>(c)))
#define EXT8(v,n) ((U8)wasm_u8x16_extract_lane(v,n))
#define EXT16(v,n) ((U16)wasm_u16x8_extract_lane(v,n))
#define EXT32(v,n) ((U32)wasm_i32x4_extract_lane(v,n))
#define EXT64(v,n) ((U64)wasm_i64x2_extract_lane(v,n))
#define INS8(v,n,x) wasm_i8x16_replace_lane(v,n,(int8_t)(x))
#define INS16(v,n,x) wasm_i16x8_replace_lane(v,n,(int16_t)(x))
#define INS32(v,n,x) wasm_i32x4_replace_lane(v,n,(int32_t)(x))
#define INS64(v,n,x) wasm_i64x2_replace_lane(v,n,(int64_t)(x))
#define F0(v) wasm_f32x4_extract_lane(v,0)
#define D0(v) wasm_f64x2_extract_lane(v,0)
#define FROMF(x) wasm_f32x4_replace_lane(ZERO,0,x)
#define FROMD(x) wasm_f64x2_replace_lane(ZERO,0,x)
I V fromg(uint64_t x){return wasm_i64x2_replace_lane(ZERO,0,(int64_t)x);}
I V lowq(V a){return wasm_i64x2_shuffle(a,ZERO,0,2);}
I V movss(V a,V b){return wasm_i32x4_shuffle(a,b,4,1,2,3);}
I V movsd(V a,V b){return wasm_i64x2_shuffle(a,b,2,1);}
/* packed and scalar arithmetic; x86 min/max return the second operand when unordered or equal */
#define ARITH(n,op) I V n##ps(V a,V b){return wasm_f32x4_##op(a,b);} I V n##pd(V a,V b){return wasm_f64x2_##op(a,b);} \
  I V n##ss(V a,V b){return movss(a,n##ps(a,b));} I V n##sd(V a,V b){return movsd(a,n##pd(a,b));}
ARITH(add,add) ARITH(sub,sub) ARITH(mul,mul) ARITH(div,div)
I V minps(V a,V b){return wasm_f32x4_pmin(b,a);} I V maxps(V a,V b){return wasm_f32x4_pmax(b,a);}
I V minpd(V a,V b){return wasm_f64x2_pmin(b,a);} I V maxpd(V a,V b){return wasm_f64x2_pmax(b,a);}
I V minss(V a,V b){return movss(a,minps(a,b));} I V maxss(V a,V b){return movss(a,maxps(a,b));}
I V minsd(V a,V b){return movsd(a,minpd(a,b));} I V maxsd(V a,V b){return movsd(a,maxpd(a,b));}
I V sqrtps(V a){return wasm_f32x4_sqrt(a);} I V sqrtpd(V a){return wasm_f64x2_sqrt(a);}
I V sqrtss(V a,V b){return movss(a,sqrtps(b));} I V sqrtsd(V a,V b){return movsd(a,sqrtpd(b));}
/* the CPU gives 12-bit approximations here; these are exact, so results differ in the low bits */
I V rcpps(V a){return wasm_f32x4_div(wasm_f32x4_const_splat(1),a);} I V rsqrtps(V a){return rcpps(sqrtps(a));}
I V rcpss(V a,V b){return movss(a,rcpps(b));} I V rsqrtss(V a,V b){return movss(a,rsqrtps(b));}
I V pand(V a,V b){return wasm_v128_and(a,b);} I V por(V a,V b){return wasm_v128_or(a,b);}
I V pxor(V a,V b){return wasm_v128_xor(a,b);} I V pandn(V a,V b){return wasm_v128_andnot(b,a);}
#define andps pand
#define andpd pand
#define orps por
#define orpd por
#define xorps pxor
#define xorpd pxor
#define andnps pandn
#define andnpd pandn
#define WRAP2(n,w) I V n(V a,V b){return w(a,b);}
WRAP2(paddb,wasm_i8x16_add) WRAP2(paddw,wasm_i16x8_add) WRAP2(paddd,wasm_i32x4_add) WRAP2(paddq,wasm_i64x2_add)
WRAP2(psubb,wasm_i8x16_sub) WRAP2(psubw,wasm_i16x8_sub) WRAP2(psubd,wasm_i32x4_sub) WRAP2(psubq,wasm_i64x2_sub)
WRAP2(pmullw,wasm_i16x8_mul) WRAP2(pmulld,wasm_i32x4_mul) WRAP2(pmaddwd,wasm_i32x4_dot_i16x8)
WRAP2(pminsd,wasm_i32x4_min) WRAP2(pmaxsd,wasm_i32x4_max) WRAP2(pminud,wasm_u32x4_min) WRAP2(pmaxud,wasm_u32x4_max)
WRAP2(pminsw,wasm_i16x8_min) WRAP2(pmaxsw,wasm_i16x8_max) WRAP2(pminub,wasm_u8x16_min) WRAP2(pmaxub,wasm_u8x16_max)
WRAP2(pcmpeqb,wasm_i8x16_eq) WRAP2(pcmpeqw,wasm_i16x8_eq) WRAP2(pcmpeqd,wasm_i32x4_eq) WRAP2(pcmpeqq,wasm_i64x2_eq)
WRAP2(pcmpgtb,wasm_i8x16_gt) WRAP2(pcmpgtw,wasm_i16x8_gt) WRAP2(pcmpgtd,wasm_i32x4_gt)
WRAP2(packuswb,wasm_u8x16_narrow_i16x8) WRAP2(packsswb,wasm_i8x16_narrow_i16x8)
WRAP2(packssdw,wasm_i16x8_narrow_i32x4) WRAP2(packusdw,wasm_u16x8_narrow_i32x4)
WRAP2(paddusb,wasm_u8x16_add_sat) WRAP2(paddusw,wasm_u16x8_add_sat) WRAP2(psubusb,wasm_u8x16_sub_sat)
WRAP2(psubusw,wasm_u16x8_sub_sat) WRAP2(pavgb,wasm_u8x16_avgr) WRAP2(pavgw,wasm_u16x8_avgr)
I V pmuludq(V a,V b){V m=wasm_i64x2_const_splat(0xffffffff);return wasm_i64x2_mul(pand(a,m),pand(b,m));}
I V pmulhw(V a,V b){return wasm_i16x8_shuffle(wasm_i32x4_extmul_low_i16x8(a,b),wasm_i32x4_extmul_high_i16x8(a,b),1,3,5,7,9,11,13,15);}
I V pmulhuw(V a,V b){return wasm_i16x8_shuffle(wasm_u32x4_extmul_low_u16x8(a,b),wasm_u32x4_extmul_high_u16x8(a,b),1,3,5,7,9,11,13,15);}
I V punpcklbw(V a,V b){return wasm_i8x16_shuffle(a,b,0,16,1,17,2,18,3,19,4,20,5,21,6,22,7,23);}
I V punpckhbw(V a,V b){return wasm_i8x16_shuffle(a,b,8,24,9,25,10,26,11,27,12,28,13,29,14,30,15,31);}
I V punpcklwd(V a,V b){return wasm_i16x8_shuffle(a,b,0,8,1,9,2,10,3,11);}
I V punpckhwd(V a,V b){return wasm_i16x8_shuffle(a,b,4,12,5,13,6,14,7,15);}
I V punpckldq(V a,V b){return wasm_i32x4_shuffle(a,b,0,4,1,5);}
I V punpckhdq(V a,V b){return wasm_i32x4_shuffle(a,b,2,6,3,7);}
I V punpcklqdq(V a,V b){return wasm_i64x2_shuffle(a,b,0,2);}
I V punpckhqdq(V a,V b){return wasm_i64x2_shuffle(a,b,1,3);}
#define unpcklps punpckldq
#define unpckhps punpckhdq
#define unpcklpd punpcklqdq
#define unpckhpd punpckhqdq
I V pshufb(V a,V b){return wasm_i8x16_swizzle(a,pand(b,wasm_i8x16_const_splat((int8_t)0x8f)));}
I V haddps(V a,V b){return addps(wasm_i32x4_shuffle(a,b,0,2,4,6),wasm_i32x4_shuffle(a,b,1,3,5,7));}
I V hsubps(V a,V b){return subps(wasm_i32x4_shuffle(a,b,0,2,4,6),wasm_i32x4_shuffle(a,b,1,3,5,7));}
I V addsubps(V a,V b){return wasm_i32x4_shuffle(subps(a,b),addps(a,b),0,5,2,7);}
WRAP2(paddsw,wasm_i16x8_add_sat) WRAP2(paddsb,wasm_i8x16_add_sat) WRAP2(psubsw,wasm_i16x8_sub_sat)
WRAP2(psubsb,wasm_i8x16_sub_sat) WRAP2(pmaxuw,wasm_u16x8_max) WRAP2(pminuw,wasm_u16x8_min) WRAP2(pmaxsb,wasm_i8x16_max)
WRAP2(pminsb,wasm_i8x16_min) WRAP2(pcmpgtq,wasm_i64x2_gt)
I V addsubpd(V a,V b){return wasm_i64x2_shuffle(subpd(a,b),addpd(a,b),0,3);}
I V haddpd(V a,V b){return addpd(unpcklpd(a,b),unpckhpd(a,b));}
I V phaddd(V a,V b){return paddd(wasm_i32x4_shuffle(a,b,0,2,4,6),wasm_i32x4_shuffle(a,b,1,3,5,7));}
I V phaddw(V a,V b){return paddw(wasm_i16x8_shuffle(a,b,0,2,4,6,8,10,12,14),wasm_i16x8_shuffle(a,b,1,3,5,7,9,11,13,15));}
I V pmaddubsw(V a,V b){V e=wasm_i16x8_mul(wasm_v128_and(a,wasm_i16x8_const_splat(255)),wasm_i16x8_shr(wasm_i16x8_shl(b,8),8));
  return wasm_i16x8_add_sat(e,wasm_i16x8_mul(wasm_u16x8_shr(a,8),wasm_i16x8_shr(b,8)));}
I V psadbw(V a,V b){V d=wasm_v128_or(wasm_u8x16_sub_sat(a,b),wasm_u8x16_sub_sat(b,a));
  d=wasm_u32x4_extadd_pairwise_u16x8(wasm_u16x8_extadd_pairwise_u8x16(d));
  return wasm_i64x2_add(wasm_v128_and(d,wasm_i64x2_const_splat(0xffffffff)),wasm_u64x2_shr(d,32));}
I V psignd(V a,V b){V n=wasm_i32x4_shr(b,31);return pand(wasm_i32x4_sub(wasm_v128_xor(a,n),n),wasm_i32x4_ne(b,ZERO));}
I V pmuldq(V a,V b){return wasm_i64x2_mul(wasm_i64x2_shr(wasm_i64x2_shl(a,32),32),wasm_i64x2_shr(wasm_i64x2_shl(b,32),32));}
/* one operand */
I V cvtdq2ps(V a){return wasm_f32x4_convert_i32x4(a);}
I V cvttps2dq(V a){V big=wasm_f32x4_lt(a,wasm_f32x4_const_splat(2147483648.0f));
  return wasm_v128_bitselect(wasm_i32x4_trunc_sat_f32x4(a),wasm_i32x4_const_splat(INT32_MIN),big);}
I V cvtps2dq(V a){return cvttps2dq(wasm_f32x4_nearest(a));}
I V movshdup(V a){return wasm_i32x4_shuffle(a,a,1,1,3,3);} I V movsldup(V a){return wasm_i32x4_shuffle(a,a,0,0,2,2);}
I V movddup(V a){return wasm_i64x2_shuffle(a,a,0,0);}
I V pabsd(V a){return wasm_i32x4_abs(a);} I V pabsw(V a){return wasm_i16x8_abs(a);} I V pabsb(V a){return wasm_i8x16_abs(a);}
I V pmovzxbw(V a){return wasm_u16x8_extend_low_u8x16(a);} I V pmovsxbw(V a){return wasm_i16x8_extend_low_i8x16(a);}
I V pmovzxwd(V a){return wasm_u32x4_extend_low_u16x8(a);} I V pmovsxwd(V a){return wasm_i32x4_extend_low_i16x8(a);}
I V pmovzxdq(V a){return wasm_u64x2_extend_low_u32x4(a);} I V pmovsxdq(V a){return wasm_i64x2_extend_low_i32x4(a);}
I V pmovzxbd(V a){return pmovzxwd(pmovzxbw(a));} I V pmovsxbd(V a){return pmovsxwd(pmovsxbw(a));}
I V pmovzxbq(V a){return pmovzxdq(pmovzxbd(a));} I V pmovzxwq(V a){return pmovzxdq(pmovzxwd(a));}
I V pmovsxbq(V a){return pmovsxdq(pmovsxbd(a));} I V pmovsxwq(V a){return pmovsxdq(pmovsxwd(a));}
I V cvtps2pd(V a){return wasm_f64x2_promote_low_f32x4(a);} I V cvtpd2ps(V a){return wasm_f32x4_demote_f64x2_zero(a);}
I V cvtdq2pd(V a){return wasm_f64x2_convert_low_i32x4(a);}
I V cvtss2sd(V a,V b){return movsd(a,cvtps2pd(b));} I V cvtsd2ss(V a,V b){return movss(a,cvtpd2ps(b));}
#define NEAREST(x) __builtin_rint(x)
I U32 TOI32(double x){return x>-2147483649.0&&x<2147483648.0?(U32)(S32)x:0x80000000u;}
I U64 TOI64(double x){return x>=-9223372036854775808.0&&x<9223372036854775808.0?(U64)(S64)x:UINT64_C(1)<<63;}
I V cvtpd2dq(V a,int t){double x=D0(a),y=wasm_f64x2_extract_lane(a,1);
  return wasm_i32x4_make((int)TOI32(t?x:NEAREST(x)),(int)TOI32(t?y:NEAREST(y)),0,0);}
/* comparisons */
#define CMPS(t,s) I V cmp_eq_##s(V a,V b){return wasm_##t##_eq(a,b);} I V cmp_lt_##s(V a,V b){return wasm_##t##_lt(a,b);} \
 I V cmp_le_##s(V a,V b){return wasm_##t##_le(a,b);} I V cmp_neq_##s(V a,V b){return wasm_##t##_ne(a,b);} \
 I V cmp_unord_##s(V a,V b){return por(wasm_##t##_ne(a,a),wasm_##t##_ne(b,b));} \
 I V cmp_ord_##s(V a,V b){return pand(wasm_##t##_eq(a,a),wasm_##t##_eq(b,b));} \
 I V cmp_nlt_##s(V a,V b){return wasm_v128_not(cmp_lt_##s(a,b));} I V cmp_nle_##s(V a,V b){return wasm_v128_not(cmp_le_##s(a,b));} \
 I V cmp_ge_##s(V a,V b){return wasm_##t##_ge(a,b);} I V cmp_gt_##s(V a,V b){return wasm_##t##_gt(a,b);} \
 I V cmp_nge_##s(V a,V b){return wasm_v128_not(cmp_ge_##s(a,b));} I V cmp_ngt_##s(V a,V b){return wasm_v128_not(cmp_gt_##s(a,b));} \
 I V cmp_eq_uq_##s(V a,V b){return por(cmp_eq_##s(a,b),cmp_unord_##s(a,b));} \
 I V cmp_neq_oq_##s(V a,V b){return pand(cmp_neq_##s(a,b),cmp_ord_##s(a,b));} \
 I V cmp_false_##s(V a,V b){return ZERO;} I V cmp_true_##s(V a,V b){return wasm_i32x4_const_splat(-1);}
CMPS(f32x4,ps) CMPS(f64x2,pd)
/* shuffles with constants */
#define SHUFPS(a,b,k) wasm_i32x4_shuffle(a,b,(k)&3,(k)>>2&3,4+((k)>>4&3),4+((k)>>6&3))
#define PSHUFD(a,k) wasm_i32x4_shuffle(a,a,(k)&3,(k)>>2&3,(k)>>4&3,(k)>>6&3)
#define SHUFPD(a,b,k) wasm_i64x2_shuffle(a,b,(k)&1,2+((k)>>1&1))
#define PSHUFLW(a,k) wasm_i16x8_shuffle(a,a,(k)&3,(k)>>2&3,(k)>>4&3,(k)>>6&3,4,5,6,7)
#define PSHUFHW(a,k) wasm_i16x8_shuffle(a,a,0,1,2,3,4+((k)&3),4+((k)>>2&3),4+((k)>>4&3),4+((k)>>6&3))
#define BLENDPS(a,b,k) wasm_i32x4_shuffle(a,b,(k)&1?4:0,(k)&2?5:1,(k)&4?6:2,(k)&8?7:3)
#define BLENDPD(a,b,k) wasm_i64x2_shuffle(a,b,(k)&1?2:0,(k)&2?3:1)
#define PBL(k,n) ((k)>>n&1?8+n:n)
#define PBLENDW(a,b,k) wasm_i16x8_shuffle(a,b,PBL(k,0),PBL(k,1),PBL(k,2),PBL(k,3),PBL(k,4),PBL(k,5),PBL(k,6),PBL(k,7))
/* bytes k.. of b:a, for k 0..16 */
#define PA(k,n) ((k)+n)
#define PALIGNR(a,b,k) wasm_i8x16_shuffle(b,a,PA(k,0),PA(k,1),PA(k,2),PA(k,3),PA(k,4),PA(k,5),PA(k,6),PA(k,7),PA(k,8),PA(k,9),PA(k,10),PA(k,11),PA(k,12),PA(k,13),PA(k,14),PA(k,15))
I V zmask(V a,int k){return pand(a,wasm_i32x4_make(k&1?0:-1,k&2?0:-1,k&4?0:-1,k&8?0:-1));}
#define INSERTPS(a,b,k) zmask(wasm_i32x4_replace_lane(a,(k)>>4&3,wasm_i32x4_extract_lane(b,(k)>>6&3)),(k)&15)
I V dpps_(V a,V b,int k){V m=zmask(mulps(a,b),~(k>>4)&15);V s=addps(m,wasm_i32x4_shuffle(m,m,1,1,3,3));
  s=addps(s,wasm_i32x4_shuffle(s,s,2,2,2,2));return zmask(wasm_i32x4_shuffle(s,s,0,0,0,0),~k&15);}
I V dppd_(V a,V b,int k){V m=mulpd(a,b);m=pand(m,wasm_i64x2_make(k&16?-1:0,k&32?-1:0));m=addpd(m,unpckhpd(m,m));
  return pand(movddup(m),wasm_i64x2_make(k&1?-1:0,k&2?-1:0));}
#define DPPD(a,b,k) dppd_(a,b,k)
#define DPPS(a,b,k) dpps_(a,b,k)
I V roundps_(V a,int k){k&=7;return k==1?wasm_f32x4_floor(a):k==2?wasm_f32x4_ceil(a):k==3?wasm_f32x4_trunc(a):wasm_f32x4_nearest(a);}
I V roundpd_(V a,int k){k&=7;return k==1?wasm_f64x2_floor(a):k==2?wasm_f64x2_ceil(a):k==3?wasm_f64x2_trunc(a):wasm_f64x2_nearest(a);}
#define ROUNDPS(a,k) roundps_(a,k)
#define ROUNDPD(a,k) roundpd_(a,k)
I V permilpsv(V a,V c){V i=pand(c,wasm_i32x4_const_splat(3));
  return wasm_i8x16_swizzle(a,paddb(wasm_i32x4_mul(i,wasm_i32x4_const_splat(0x04040404)),wasm_i32x4_const_splat(0x03020100)));}
I V permilpdv(V a,V c){return wasm_i64x2_make(wasm_i64x2_extract_lane(c,0)&2?wasm_i64x2_extract_lane(a,1):wasm_i64x2_extract_lane(a,0),
  wasm_i64x2_extract_lane(c,1)&2?wasm_i64x2_extract_lane(a,1):wasm_i64x2_extract_lane(a,0));}
I V blendvps(V a,V b,V m){return wasm_v128_bitselect(b,a,wasm_i32x4_shr(m,31));}
I V blendvpd(V a,V b,V m){return wasm_v128_bitselect(b,a,wasm_i64x2_shr(m,63));}
I V pblendvb(V a,V b,V m){return wasm_v128_bitselect(b,a,wasm_i8x16_shr(m,7));}
#define SHCOUNT(v) EXT64(v,0)
#define SHL_(n,w,b) I V n(V a,uint64_t c){return c>=b?ZERO:w(a,(uint32_t)c);}
#define SAR_(n,w,b) I V n(V a,uint64_t c){return w(a,c>=b?b-1:(uint32_t)c);}
SHL_(pslld,wasm_i32x4_shl,32) SHL_(psrld,wasm_u32x4_shr,32) SHL_(psllw,wasm_i16x8_shl,16) SHL_(psrlw,wasm_u16x8_shr,16)
SHL_(psllq,wasm_i64x2_shl,64) SHL_(psrlq,wasm_u64x2_shr,64) SAR_(psrad,wasm_i32x4_shr,32) SAR_(psraw,wasm_i16x8_shr,16)
#define movmskps(a) ((U32)wasm_i32x4_bitmask(a))
#define movmskpd(a) ((U32)wasm_i64x2_bitmask(a))
#define pmovmskb(a) ((U32)wasm_i8x16_bitmask(a))
#define ANY(a) wasm_v128_any_true(a)
#define SIGNS32(a) pand(a,wasm_i32x4_const_splat(INT32_MIN))
#define SIGNS64(a) pand(a,wasm_i64x2_const_splat(INT64_MIN))
I V maskload32(uint64_t a,V m){uint32_t r[4]={0},k=movmskps(m);for(int i=0;i<4;++i)if(k>>i&1)r[i]=LD32(a+4*i);return wasm_v128_load(r);}
I V maskload64(uint64_t a,V m){uint64_t r[2]={0},k=movmskpd(m);for(int i=0;i<2;++i)if(k>>i&1)r[i]=LD64(a+8*i);return wasm_v128_load(r);}
I void maskstore32(uint64_t a,V m,V v){uint32_t r[4],k=movmskps(m);wasm_v128_store(r,v);for(int i=0;i<4;++i)if(k>>i&1)ST32(a+4*i,r[i]);}
I void maskstore64(uint64_t a,V m,V v){uint64_t r[2],k=movmskpd(m);wasm_v128_store(r,v);for(int i=0;i<2;++i)if(k>>i&1)ST64(a+8*i,r[i]);}
/* the runtime */
extern volatile uint32_t settings[16];         /* what the player chose before the start: options.py, boot_services.h */
void icall(Ctx*c,uint64_t address);              /* the function at a guest address */
void trap(Ctx*c,uint64_t address);               /* int3, ud2, code that has no translation */
uint64_t guest_tsc(void); void guest_cpuid(uint32_t leaf,uint32_t sub,uint32_t*out);
/* x87.h */
void x87_push(Ctx*c,uint64_t a,int kind); void x87_store(Ctx*c,uint64_t a,int kind,int pop,int truncate);
void x87_memory(Ctx*c,int op,uint64_t a,int kind); void x87_register(Ctx*c,int op,int i,int back,int pop);
uint32_t x87_compare(Ctx*c,int i,int pop); void x87_copy(Ctx*c,int i,int how); void x87_misc(Ctx*c,int b);
uint32_t x87_status(Ctx*c); void x87_environment(Ctx*c,uint64_t a,int store);
uint32_t pcmpstr(V a,V b,int64_t la,int64_t lb,int mode,uint32_t*flags); V pcmpmask(uint32_t r,int mode);
V phminposuw(V a); V insertq(V a,V b,uint32_t length,uint32_t index); V pclmulqdq(V a,V b,int k);
V aes(V a,V key,int how); V aeskeygenassist(V a,int rcon);
int cas128(uint64_t a,uint64_t*expected,const uint64_t*desired);
V cvtph2ps(V a); V cvtps2ph(V a,int rounding);
I void spin_hint(void){}
