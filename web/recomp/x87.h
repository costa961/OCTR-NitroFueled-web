/* The x87 unit with its real 80-bit precision, on integers, and the CPU's string, AES and carry-less instructions.
 * Not kept: the exception flags of the status word and the tag word. Included by support.h. */
#pragma once
typedef struct { uint64_t m; int e,s; } X;      /* e: as stored, but below 1 for a normalized denormal; m: bit 63 is the 1 */
#define ST_(i) (&c->st[(c->top+(i))&7])
#define SPECIAL 0x7fff
#define NAN_ ((X){UINT64_C(3)<<62,SPECIAL,1})
static X normal(uint64_t m,int e,int s){if(e==SPECIAL)return (X){m,e,s};if(!m)return (X){0,0,s};if(!e)e=1;int k=__builtin_clzll(m);return (X){m<<k,e-k,s};}
static X get_(const St *p){return normal(p->m,p->se&0x7fff,p->se>>15&1);}
static int isnan_(X a){return a.e==SPECIAL&&a.m<<1;} static int isinf_(X a){return a.e==SPECIAL&&!(a.m<<1);}
static int above(int s,uint64_t rest,int odd,int rc){   /* rest: the bits cut, the first at 63, the last sticky */
    return rc==0?rest>UINT64_C(1)<<63||(rest==UINT64_C(1)<<63&&odd):rc==1?s&&rest:rc==2?!s&&rest:0;}
/* f/2^127 * 2^(e-16383), f with bit 127 set, to p bits (and the exponent range low..high): a stored form */
static X fit(int s,int e,U128 f,int p,int low,int rc){
    int cut=128-p,shift=e<low?low-e:0;U128 lost=0;
    if(shift){if(shift>127){lost=1;f=0;}else{lost=(f&(((U128)1<<shift)-1))!=0;f>>=shift;}f|=lost;e=low;}
    U128 rest=f<<(128-cut);uint64_t r=(uint64_t)(rest>>64)|((uint64_t)rest!=0);
    f=f>>cut;if(above(s,r,(int)(f&1),rc)){++f;if(f>>p){f>>=1;++e;}}
    uint64_t m=(uint64_t)f<<(64-p);return (X){m,e,s};}   /* bit 63 clear: denormal, exponent low */
static void set_(Ctx *c,St *d,int s,int e,U128 f){
    static const int bits[4]={24,64,53,64};int rc=c->cw>>10&3,p=bits[c->cw>>8&3];X r=fit(s,e,f,p,1,rc);
    if(r.e>=SPECIAL){int inf=rc==0||(rc==1&&s)||(rc==2&&!s);d->m=inf?UINT64_C(1)<<63:~UINT64_C(0)<<(64-p);d->se=(inf?SPECIAL:SPECIAL-1)|s<<15;return;}
    d->m=r.m;d->se=(r.m>>63?r.e:0)|s<<15;}
static void put_(St *d,X a){       /* exact */
    if(a.m&&a.e<1){a.m>>=1-a.e;a.e=0;}d->m=a.m;d->se=(a.m?a.e:0)|a.s<<15;}
static X nan_(X a,X b){X r=!isnan_(a)?b:!isnan_(b)?a:(a.m<<2)>(b.m<<2)||((a.m<<2)==(b.m<<2)&&!a.s)?a:b;r.m|=UINT64_C(3)<<62;return r;}
static void add_(Ctx *c,St *d,X a,X b){
    if(isnan_(a)||isnan_(b)){put_(d,nan_(a,b));return;}
    if(isinf_(a)||isinf_(b)){put_(d,isinf_(a)&&isinf_(b)&&a.s!=b.s?NAN_:isinf_(a)?a:b);return;}
    int down=(c->cw>>10&3)==1;
    if(!a.m&&!b.m){put_(d,(X){0,0,a.s==b.s?a.s:down});return;}
    if(!a.m||(b.m&&(b.e>a.e||(b.e==a.e&&b.m>a.m)))){X t=a;a=b;b=t;}
    if(!b.m){set_(c,d,a.s,a.e,(U128)a.m<<64);return;}
    U128 x=(U128)a.m<<63,y=(U128)b.m<<63;int k=a.e-b.e;y=k>126?1:k?y>>k|((y&(((U128)1<<k)-1))!=0):y;
    x=a.s==b.s?x+y:x-y;if(!x){put_(d,(X){0,0,down});return;}
    int z=(uint64_t)(x>>64)?__builtin_clzll((uint64_t)(x>>64)):64+__builtin_clzll((uint64_t)x);set_(c,d,a.s,a.e+1-z,x<<z);}
static void mul_(Ctx *c,St *d,X a,X b){
    if(isnan_(a)||isnan_(b)){put_(d,nan_(a,b));return;}int s=a.s^b.s;
    if(isinf_(a)||isinf_(b)){put_(d,!a.m||!b.m?NAN_:(X){UINT64_C(1)<<63,SPECIAL,s});return;}
    if(!a.m||!b.m){put_(d,(X){0,0,s});return;}
    U128 f=(U128)a.m*b.m;int e=a.e+b.e-16382;if(!(f>>127)){f<<=1;--e;}set_(c,d,s,e,f);}
static void div_(Ctx *c,St *d,X a,X b){
    if(isnan_(a)||isnan_(b)){put_(d,nan_(a,b));return;}int s=a.s^b.s;
    if((isinf_(a)&&isinf_(b))||(!a.m&&!b.m)){put_(d,NAN_);return;}
    if(isinf_(a)||!b.m){put_(d,(X){UINT64_C(1)<<63,SPECIAL,s});return;}
    if(isinf_(b)||!a.m){put_(d,(X){0,0,s});return;}
    uint64_t one=a.m>=b.m,r=a.m-(one?b.m:0),h,l;U128 n=(U128)r<<64;h=n/b.m;r=n%b.m;n=(U128)r<<64;l=n/b.m;r=n%b.m;
    U128 f=(U128)one<<127|(U128)h<<63|l>>1|((l&1)||r);int e=a.e-b.e+16383;if(!one){f<<=1;--e;}set_(c,d,s,e,f);}
static void sqrt_(Ctx *c,St *d,X a){
    if(isnan_(a)){put_(d,nan_(a,a));return;}if(!a.m){put_(d,a);return;}if(a.s){put_(d,NAN_);return;}if(isinf_(a)){put_(d,a);return;}
    int e=a.e-16383,odd=e&1;U128 n=(U128)a.m<<(63+odd),rem=0,root=0;     /* two integer bits, 126 of fraction */
    for(int i=0;i<67;++i){rem=rem<<2|(i<64?(uint64_t)(n>>(126-2*i))&3:0);U128 t=root<<2|1;root<<=1;if(rem>=t){rem-=t;root|=1;}}
    set_(c,d,0,(e-odd)/2+16383,root<<61|(rem!=0));}
/* the value as an integer, rounded; 2^63 and more give the "indefinite" one */
static int64_t whole(X a,int rc,int bits){
    int64_t bad=(int64_t)(UINT64_C(1)<<(bits-1));if(bits<64)bad=-bad;if(!a.m)return 0;int k=a.e-16383;if(a.e==SPECIAL||k>63)return bad;
    uint64_t v,r;if(k<-1){v=0;r=1;}else if(k==-1){v=0;r=a.m;}else{v=a.m>>(63-k);r=k==63?0:a.m<<(k+1);}
    v+=above(a.s,r,v&1,rc);uint64_t max=(UINT64_C(1)<<(bits-1))-!a.s;return v>max||(k==63&&!v)?bad:a.s?-(int64_t)v:(int64_t)v;}
static X load(uint64_t a,int kind){             /* 1: m32, 2: m64, 3: m80, -n: integer of n bytes */
    if(kind==1){uint32_t v=LD32(a);int e=v>>23&255;return normal((uint64_t)(v&0x7fffff)<<40|(uint64_t)(e!=0)<<63,e==255?SPECIAL:e?e+16256:16257,v>>31);}
    if(kind==2){uint64_t v=LD64(a);int e=v>>52&2047;return normal((v<<12>>1)|(uint64_t)(e!=0)<<63,e==2047?SPECIAL:e?e+15360:15361,v>>63);}
    if(kind==3)return normal(LD64(a),LD16(a+8)&0x7fff,LD16(a+8)>>15);
    int64_t v=kind==-2?(int16_t)LD16(a):kind==-4?(int32_t)LD32(a):(int64_t)LD64(a);
    return normal(v<0?-(uint64_t)v:(uint64_t)v,v?16383+63:0,v<0);}
void x87_push(Ctx *c,uint64_t a,int kind){X v=load(a,kind);if(isnan_(v)&&kind!=3)v.m|=UINT64_C(3)<<62;c->top=(c->top-1)&7;put_(ST_(0),v);}
void x87_store(Ctx *c,uint64_t a,int kind,int pop,int truncate){
    X v=get_(ST_(0));int rc=truncate?3:c->cw>>10&3;
    if(kind==3){ST64(a,ST_(0)->m);ST16(a+8,ST_(0)->se);}
    else if(kind<0){int64_t w=whole(v,rc,-8*kind);if(kind==-2)ST16(a,w);else if(kind==-4)ST32(a,w);else ST64(a,w);}
    else{int p=kind==1?24:53,bias=kind==1?16256:15360,max=kind==1?255:2047;uint64_t r;
        if(v.e==SPECIAL)r=(uint64_t)max<<(p-1)|(isnan_(v)?(v.m|UINT64_C(1)<<62)<<1>>(65-p):0);else if(!v.m)r=0;
        else{X f=fit(v.s,v.e,(U128)v.m<<64,p,bias+1,rc);int e=f.m>>63?f.e-bias:0;
            if(e>=max){int inf=rc==0||(rc==1&&v.s)||(rc==2&&!v.s);r=((uint64_t)max<<(p-1))-!inf;}else r=(uint64_t)e<<(p-1)|f.m<<1>>(65-p);}
        if(kind==1)ST32(a,r|(uint64_t)v.s<<31);else ST64(a,r|(uint64_t)v.s<<63);}
    if(pop)c->top=(c->top+1)&7;}
static uint32_t order(X a,X b){                 /* zf | pf<<1 | cf<<2 */
    if(isnan_(a)||isnan_(b))return 7;if(!a.m&&!b.m)return 1;if(a.s!=b.s&&(a.m||b.m))return !a.m?(b.s?0:4):a.s?4:0;
    if(a.e==b.e&&a.m==b.m)return 1;int less=!a.m?1:!b.m?0:a.e<b.e||(a.e==b.e&&a.m<b.m);return less!=a.s?4:0;}
static void status(Ctx *c,uint32_t o){c->sw=(c->sw&~0x4700u)|(o&1)<<14|(o>>1&1)<<10|(o>>2&1)<<8;}
static void arithmetic(Ctx *c,St *d,int op,X a,X b,int n){   /* a op b; the reversed ones swap */
    switch(op){case 0:add_(c,d,a,b);break;case 1:mul_(c,d,a,b);break;case 2:case 3:status(c,order(a,b));break;
        case 4:b.s^=!isnan_(b);add_(c,d,a,b);break;case 5:a.s^=!isnan_(a);add_(c,d,b,a);break;case 6:div_(c,d,a,b);break;case 7:div_(c,d,b,a);}
    if(n)c->top=(c->top+n)&7;}
void x87_memory(Ctx *c,int op,uint64_t a,int kind){arithmetic(c,ST_(0),op,get_(ST_(0)),load(a,kind),op==3);}
void x87_register(Ctx *c,int op,int i,int back,int pop){arithmetic(c,ST_(back?i:0),op,get_(ST_(0)),get_(ST_(i)),pop);}
uint32_t x87_compare(Ctx *c,int i,int pop){uint32_t o=order(get_(ST_(0)),get_(ST_(i)));c->top=(c->top+pop)&7;return o;}
void x87_copy(Ctx *c,int i,int how){             /* 0 push st(i), 1 exchange, 2 store to st(i), 3 the same and pop, 4 st(0)=st(i) */
    St t=*ST_(i);if(how==0){c->top=(c->top-1)&7;*ST_(0)=t;}else if(how==1){*ST_(i)=*ST_(0);*ST_(0)=t;}else if(how==4)*ST_(0)=t;
    else{*ST_(i)=*ST_(0);if(how==3)c->top=(c->top+1)&7;}}
static void remainder_(Ctx *c,int nearest){   /* all the way in one go, so C2 (not finished) stays clear */
    X a=get_(ST_(0)),b=get_(ST_(1));St *d=ST_(0);c->sw&=~0x4700u;
    if(isnan_(a)||isnan_(b)){put_(d,nan_(a,b));return;}if(isinf_(a)||!b.m){put_(d,NAN_);return;}if(!a.m||isinf_(b))return;
    int k=a.e-b.e,s=a.s;if(k<-1)return;uint64_t q=0;
    U128 r=a.m,y=(U128)b.m<<1;                    /* both in units of half the last bit of b */
    if(k>=0){r<<=1;for(;;--k){q<<=1;if(r>=y){r-=y;q|=1;}if(!k)break;r<<=1;}}
    if(nearest&&(2*r>y||(2*r==y&&(q&1)))){++q;r=y-r;s^=1;}
    c->sw|=(q&1)<<9|(q>>1&1)<<14|(q>>2&1)<<8;
    if(!r){put_(d,(X){0,0,a.s});return;}
    int e=b.e-1;if(r>>64){r>>=1;++e;}int z=__builtin_clzll((uint64_t)r);put_(d,(X){(uint64_t)r<<z,e-z,s});}
void x87_misc(Ctx *c,int b){                    /* D9 E0..FF */
    static const St constant[7]={{UINT64_C(0x8000000000000000),0x3fff},{UINT64_C(0xd49a784bcd1b8afe),0x4000},{UINT64_C(0xb8aa3b295c17f0bc),0x3fff},
        {UINT64_C(0xc90fdaa22168c235),0x4000},{UINT64_C(0x9a209a84fbcff799),0x3ffd},{UINT64_C(0xb17217f7d1cf79ac),0x3ffe},{0,0}};
    St *d=ST_(0);X a=get_(d);
    if(b>=0xe8&&b<=0xee){c->top=(c->top-1)&7;*ST_(0)=constant[b-0xe8];return;}
    switch(b){
    case 0xe0:d->se^=0x8000;return;case 0xe1:d->se&=0x7fff;return;case 0xe4:status(c,order(a,(X){0,0,0}));return;
    case 0xe5:c->sw=(c->sw&~0x4700u)|a.s<<9|(isnan_(a)?0x100:isinf_(a)?0x500:!a.m?0x4000:a.e<1?0x4400:0x400);return;
    case 0xf4:{X e;c->top=(c->top-1)&7;if(a.e==SPECIAL||!a.m){e=isnan_(a)?a:(X){UINT64_C(1)<<63,SPECIAL,!a.m};put_(ST_(0),a);put_(d,e);return;}
        int v=a.e-16383;put_(d,normal(v<0?-v:v,v?16383+63:0,v<0));a.e=16383;put_(ST_(0),a);return;}
    case 0xf5:remainder_(c,1);return;case 0xf8:remainder_(c,0);return;
    case 0xf6:c->top=(c->top-1)&7;return;case 0xf7:c->top=(c->top+1)&7;return;case 0xfa:sqrt_(c,d,a);return;
    case 0xfc:{int k=a.e-16383;if(!a.m||k>=63){if(isnan_(a))put_(d,nan_(a,a));return;}int64_t v=whole((X){a.m,a.e,0},(c->cw>>10&3)==1?(a.s?2:3):(c->cw>>10&3)==2?(a.s?3:2):c->cw>>10&3,64);
        if(k==62&&v<0)put_(d,(X){UINT64_C(1)<<63,16383+63,a.s});else put_(d,normal(v,v?16383+63:0,a.s));return;}
    case 0xfd:{X s=get_(ST_(1));if(isnan_(a)||isnan_(s)){put_(d,nan_(a,s));return;}
        if(isinf_(s)){if(s.s?isinf_(a):!a.m)put_(d,NAN_);else put_(d,s.s?(X){0,0,a.s}:(X){UINT64_C(1)<<63,SPECIAL,a.s});return;}
        if(!a.m||isinf_(a))return;int64_t n=s.e>16383+16?(s.s?-70000:70000):whole(s,3,32);set_(c,d,a.s,a.e+(int)n,(U128)a.m<<64);return;}
    }
    trap(c,b);
}
uint32_t x87_status(Ctx *c){return (c->sw&~0x3800u)|c->top<<11;}
void x87_environment(Ctx *c,uint64_t a,int store){
    if(store){for(int i=0;i<28;i+=4)ST32(a+i,0);ST32(a,c->cw|0xffff0000u);ST32(a+4,x87_status(c)|0xffff0000u);ST32(a+8,0xffffffffu);c->cw|=63;}
    else{c->cw=LD16(a);uint32_t s=LD16(a+4);c->top=s>>11&7;c->sw=s&~0x3800u;}}

/* SSE4.2 strings: the result mask; *flags = zf | sf<<1 | of<<2 | cf<<3 */
uint32_t pcmpstr(V a,V b,int64_t la,int64_t lb,int mode,uint32_t *flags){
    uint8_t x[16],y[16];wasm_v128_store(x,a);wasm_v128_store(y,b);int w=mode&1,n=w?8:16;int32_t p[16],q[16];
    for(int i=0;i<n;++i){p[i]=w?(mode&2?(int16_t)LD16((uint64_t)(x+2*i)):LD16((uint64_t)(x+2*i))):mode&2?(int8_t)x[i]:x[i];
        q[i]=w?(mode&2?(int16_t)LD16((uint64_t)(y+2*i)):LD16((uint64_t)(y+2*i))):mode&2?(int8_t)y[i]:y[i];}
    if(la<0&&la!=INT64_MIN)la=-la;if(lb<0&&lb!=INT64_MIN)lb=-lb;
    if(mode&0x100){la=lb=n;for(int i=n-1;i>=0;--i){if(!p[i])la=i;if(!q[i])lb=i;}}
    if(la>n||la<0)la=n;if(lb>n||lb<0)lb=n;uint32_t r=0;
    for(int j=0;j<n;++j){int v=0;switch(mode>>2&3){
        case 0:if(j<lb)for(int i=0;i<la;++i)v|=p[i]==q[j];break;
        case 1:if(j<lb)for(int i=0;i+1<la;i+=2)v|=q[j]>=p[i]&&q[j]<=p[i+1];break;
        case 2:v=j<la&&j<lb?p[j]==q[j]:j>=la&&j>=lb;break;
        case 3:v=1;for(int i=0;i<la&&i+j<n;++i)v&=i+j<lb&&p[i]==q[i+j];}
        r|=(uint32_t)v<<j;}
    if(mode&0x10)r^=mode&0x20?(1u<<lb)-1:(1u<<n)-1;
    *flags=(lb<n)|(la<n)<<1|(r&1)<<2|(r!=0)<<3;return r;}
V pcmpmask(uint32_t r,int mode){uint8_t o[16]={0};if(!(mode&0x40)){o[0]=r;o[1]=r>>8;}else for(int i=0;i<16;++i)o[i]=r>>(mode&1?i/2:i)&1?255:0;return wasm_v128_load(o);}
V phminposuw(V a){uint16_t h[8],r[8]={0};wasm_v128_store(h,a);int k=0;for(int i=1;i<8;++i)if(h[i]<h[k])k=i;r[0]=h[k];r[1]=k;return wasm_v128_load(r);}
V insertq(V a,V b,uint32_t length,uint32_t index){length&=63;index&=63;uint64_t m=(length?(UINT64_C(1)<<length)-1:~UINT64_C(0))<<index;
    return wasm_i64x2_replace_lane(a,0,(int64_t)((EXT64(a,0)&~m)|(EXT64(b,0)<<index&m)));}
V pclmulqdq(V a,V b,int k){uint64_t x=k&1?EXT64(a,1):EXT64(a,0),y=k&16?EXT64(b,1):EXT64(b,0),l=0,h=0;
    for(int i=0;i<64;++i)if(y>>i&1){l^=x<<i;if(i)h^=x>>(64-i);}return wasm_i64x2_make((int64_t)l,(int64_t)h);}
static uint8_t box[256],unbox[256];static uint32_t boxes;
static uint8_t times(uint8_t a,uint8_t b){uint8_t r=0;for(;b;b>>=1){if(b&1)r^=a;a=a<<1^(a>>7?0x1b:0);}return r;}
static void make_boxes(void){if(__atomic_load_n(&boxes,5))return;
    for(int i=0;i<256;++i){uint8_t v=1,b=i;for(int e=254;e;e>>=1){if(e&1)v=times(v,b);b=times(b,b);}if(!i)v=0;
        uint8_t s=v^(v<<1|v>>7)^(v<<2|v>>6)^(v<<3|v>>5)^(v<<4|v>>4)^0x63;box[i]=s;unbox[s]=i;}
    __atomic_store_n(&boxes,1,5);}
V aes(V a,V key,int how){                       /* bit 0 decrypt, bit 1 last round, 4: only the inverse mix */
    make_boxes();uint8_t s[16],t[16];wasm_v128_store(s,a);int back=how&1||how==4;
    if(how==4)__builtin_memcpy(t,s,16);
    else for(int i=0;i<4;++i)for(int j=0;j<4;++j)t[4*i+j]=back?unbox[s[4*((i-j)&3)+j]]:box[s[4*((i+j)&3)+j]];
    if(!(how&2))for(int i=0;i<16;i+=4){uint8_t *q=t+i,u[4];__builtin_memcpy(u,q,4);
        for(int j=0;j<4;++j)q[j]=back?times(u[j],14)^times(u[(j+1)&3],11)^times(u[(j+2)&3],13)^times(u[(j+3)&3],9):times(u[j],2)^times(u[(j+1)&3],3)^u[(j+2)&3]^u[(j+3)&3];}
    return wasm_v128_xor(wasm_v128_load(t),key);}
V aeskeygenassist(V a,int rcon){make_boxes();uint32_t w[4],r[4];wasm_v128_store(w,a);
    for(int i=0;i<4;i+=2){uint32_t x=w[i+1],s=box[x&255]|box[x>>8&255]<<8|box[x>>16&255]<<16|(uint32_t)box[x>>24]<<24;r[i]=s;r[i+1]=(s>>8|s<<24)^(uint32_t)rcon;}
    return wasm_v128_load(r);}
