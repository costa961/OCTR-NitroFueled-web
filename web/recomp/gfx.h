/* What the game draws, for the renderer (web/page/gpu.mjs). As the native port's Direct3D 11 engine (gpu/shim/d3d11,
 * FrankHUN88453's port, MIT), at every draw this reads the state the game engine keeps in its device context
 * (igPS4GraphicsDeviceContext; its layout is in that engine's engine.h) instead of the packets it becomes. Here the state
 * is copied into a queue in shared memory that the renderer empties: only what the program changes between draws is
 * copied (state, descriptors, constants); textures and vertices stay where they are until the renderer has read them,
 * because a command buffer's fences are not signalled before that (boot_gpu.h). */
#include "shader_table.h"
#define DEVICE (IMAGE+0x2aebce0)
#define RING_WORDS (1u<<23)
/* written, read: words since the start; on: a renderer empties the queue */
static struct { uint32_t written,read,on,pad; uint64_t ring; uint32_t words,draws,no_shader,no_target,no_vertices,clears,copies; } gfx={.words=RING_WORDS};
EXPORT(gfx_state) uint64_t gfx_state(void){if(!gfx.ring)gfx.ring=(uint64_t)halloc(4ull*RING_WORDS);return (uint64_t)&gfx;}
enum { SKIP, DRAW, CLEAR, COPY, FLIP };
static Lock gfx_lock;
static uint32_t *record;static uint32_t filled;
static int readable(uint64_t a,uint64_t n){return a>=0x10000&&a+n<=(uint64_t)__builtin_wasm_memory_size(0)*65536&&a+n>=a;}
static uint64_t deref(uint64_t a){return readable(a,8)?Q(a):0;}
static void put(uint32_t v){record[filled++]=v;}
static void put64(uint64_t v){put(v);put(v>>32);}
static void puts_(uint64_t a,uint32_t words){__builtin_memcpy(record+filled,P(a),4ull*words);filled+=words;}
static void begin(uint32_t kind,uint32_t most){              /* room for `most` words in one piece */
    for(;;){uint32_t w=gfx.written,at=w&(RING_WORDS-1),rest=RING_WORDS-at,need=rest<most?rest+most:most,r=__atomic_load_n(&gfx.read,5);
        if(w-r+need<=RING_WORDS){uint32_t *q=P(gfx.ring);if(rest<most){q[at]=SKIP;q[at+1]=rest;w+=rest;at=0;__atomic_store_n(&gfx.written,w,5);}
            record=q+at;filled=0;put(kind);put(0);return;}
        sleep_on(&gfx.read,r,1000000);}}
static void finish(void){filled=(filled+1)&~1u;record[1]=filled;__atomic_add_fetch(&gfx.written,filled,5);wake(&gfx.written,1);}
/* which translated program: by the program's own bytes, remembered by address while its footer stays the same */
static struct { uint64_t code,mark; int32_t index; } programs[4096];
static int32_t program(uint64_t handle,int *row){
    if(!readable(handle,0x38))return -1;uint64_t g=Q(handle+0x30);if(!readable(g,16))return -1;
    uint32_t size=D(g)&0x7fffff;uint64_t code=(uint64_t)D(g+8)<<8|(uint64_t)D(g+12)<<40;if(size<8||!readable(code,size))return -1;
    uint64_t mark=0;if(D(code)==0xbeeb03ff){uint64_t f=code+((uint64_t)D(code+4)+1)*8;if(readable(f,24)&&D(f)==0x5362724f)mark=Q(f+16);}
    if(!mark){mark=0xcbf29ce484222325;for(uint32_t i=0;i<size&&i<64;++i)mark=(mark^LD8(code+i))*UINT64_C(0x100000001b3);}mark^=(uint64_t)size<<40;
    uint32_t k=(uint32_t)(code>>8)*2654435761u>>20;while(programs[k].code&&programs[k].code!=code)k=(k+1)&4095;
    if(programs[k].code!=code||programs[k].mark!=mark){
        uint64_t h=0xcbf29ce484222325;for(uint32_t i=0;i<size;++i)h=(h^LD8(code+i))*UINT64_C(0x100000001b3);
        int a=0,b=NSHADERS;while(a<b){int m=(a+b)/2;if(shaders[m].hash<h)a=m+1;else b=m;}
        programs[k].code=code;programs[k].mark=mark;programs[k].index=a<NSHADERS&&shaders[a].hash==h?a:-1;
        if(programs[k].index<0)LOG("graphics: no translated shader for the one at %x, %d bytes, hash %x",code,size,h);}
    *row=programs[k].index;return programs[k].index;}
static void put_textures(uint64_t at,uint64_t device,uint32_t mask){
    for(uint32_t m=mask&0xffff;m;m&=m-1){uint64_t t=Q(at+8*__builtin_ctz(m));if(!readable(t,32))t=device+0x580;puts_(t,8);}}
static void put_samplers(uint64_t at,int vertex,uint32_t mask){  /* the engine keeps packed keys; it expands them like this */
    for(uint32_t m=mask&0xffff;m;m&=m-1){uint32_t k=Q(at+8*__builtin_ctz(m)),s0=0,s2=0x5000000;
        if(k&&vertex){s0=k>>8&0xfff;s2=(k&0xf)<<20|0x4000000|(k&0xc0)<<18;}else if(k){s0=k>>8&0x7fff;s2=(k&0x30)<<22|(k&0xc0)<<18|(k&0xf)<<20;}
        put(s0);put(0xfff000);put(s2);put(0);}}
static void put_constants(uint64_t handle,uint32_t mask){        /* for each buffer: its slot, its words, them; then ~0 */
    uint64_t h=Q(handle+0x18);if(readable(h,0x90)){int32_t n=D(h+0x48);uint64_t data=Q(h+0x58),sizes=Q(h+0x70),slots=Q(h+0x88);
        for(int32_t k=0;k<n&&k<16;++k){uint64_t a=Q(data+8*k);uint32_t z=Q(sizes+8*k),s=D(slots+4*k);
            if(s>=13||!(mask>>s&1)||!z||z>65536||!readable(a,z))continue;put(s);put((z+3)/4);puts_(a,(z+3)/4);}}
    put(~0u);}
static void put_target(uint64_t h,int depth){
    if(!readable(h,0x84)){put(0);put(0);put(0);if(depth)put(0);return;}
    if(depth){put(D(h+0x58));put(D(h+0x80));put(D(h+0x50));put(D(h+0x54));}else{put(D(h+0x10));put(D(h+0x4c));put(D(h+0x20));}}
static void gfx_draw(uint32_t count,uint64_t index,int indexed){
    if(!gfx.on)return;uint64_t device=deref(DEVICE),x=device?deref(device+0x5b0):0;if(!x||!count)return;
    lock(&gfx_lock);gfx.draws++;
    int v=-1,p=-1,g=-1;uint64_t vh=Q(x+0x5a8),ph=Q(x+0x5b8),gh=0;program(vh,&v);if(ph)program(ph,&p);
    if(v>=0&&shaders[v].vertex==2){gh=Q(x+0x5b0);program(gh,&g);}      /* 2: the vertex half of a geometry pair */
    if(v<0||(ph&&p<0)||(gh&&(g<0||shaders[g].vertex!=3))){gfx.no_shader++;unlock(&gfx_lock);return;}
    int any=Q(x+0x170)!=0;for(int i=0;i<8;++i)any|=Q(x+0x130+8*i)!=0;if(!any){gfx.no_target++;unlock(&gfx_lock);return;}
    begin(DRAW,2048+13*16384*2);
    put(shaders[v].index);put(ph?shaders[p].index:~0u);put(count);put(indexed?D(x+0x5c4):0);put64(index);put(D(x+0x5c0));
    uint64_t ib=indexed?Q(x+0x5a0):0;if(readable(ib,16)){put64(Q(ib+8));put(D(ib));}else{put64(0);put(0);}
    puts_(x+0x0c,6);put(LD8(x+0x29));puts_(x+0x2c,4);
    put(D(x+0x104));put(D(x+0x198));put(D(x+0x10c));put(D(x+0x110));put(D(x+0x114));put(D(x+0x118));put64(Q(x+0x190));
    put_target(Q(x+0x170),1);for(int i=0;i<8;++i)put_target(Q(x+0x130+8*i),0);
    /* where each vertex input comes from: the engine's formats name them by usage */
    uint64_t header=Q(vh+0x18),elements=0;int32_t known=0;if(readable(header,0x48)){known=D(header+0x30);elements=Q(header+0x40);if(known<0||!readable(elements,12ull*known))known=0;}
    uint32_t used=0;
    for(int i=0;i<shaders[v].ninputs;++i){uint32_t usage=255,which=255,semantic=shaders[v].inputs[i],slot=15,format=0,offset=0;
        for(int32_t k=0;k<known;++k)if(D(elements+12*k+8)==semantic){usage=D(elements+12*k);which=D(elements+12*k+4);}
        for(uint32_t s=0;s<16&&usage!=255&&slot==15;++s){uint64_t f=Q(x+0x520+8*s);if(!readable(f,0x30))continue;uint64_t e=Q(f+0x18),formats=Q(f+0x28);
            if(!readable(e,12)||!readable(formats,128))continue;
            for(int k=0;k<32&&readable(e+12*k,12)&&LD8(e+12*k)!=',';++k)if(LD8(e+12*k+4)==usage&&LD8(e+12*k+5)==which){slot=s;format=D(formats+4*k);offset=LD16(e+12*k+8);used|=1u<<s;break;}}
        put(slot);put(format);put(slot==15&&usage==4?16:offset);}      /* 15: nothing feeds it; a missing color is white */
    int fed=1;put(used&0x7fff);
    for(uint32_t m=used&0x7fff;m;m&=m-1){int s=__builtin_ctz(m);uint64_t b=Q(x+0x4a0+8*s);if(!readable(b,16)){fed=0;break;}put64(Q(b+8));put(D(b));put(D(x+0x5d0+4*s));put(D(x+0x610+4*s));}
    if(!fed){gfx.no_vertices++;unlock(&gfx_lock);return;}               /* the record is not published */
    put_textures(x+0x320,device,shaders[v].textures);put_samplers(x+0x2a0,1,shaders[v].samplers);put_constants(vh,shaders[v].constants);
    if(gh){put(shaders[g].index);put_constants(gh,shaders[g].constants);}
    if(ph){put_textures(x+0x220,device,shaders[p].textures);put_samplers(x+0x1a0,0,shaders[p].samplers);put_constants(ph,shaders[p].constants);}
    finish();unlock(&gfx_lock);}
void gfx_draw_index(uint32_t count,uint64_t at){gfx_draw(count,at,1);}
void gfx_draw_auto(uint32_t count){gfx_draw(count,0,0);}
void gfx_draw_offset(uint32_t count,uint32_t offset){uint64_t d=deref(DEVICE),x=d?deref(d+0x5b0):0,b=x?deref(x+0x5a0):0;if(readable(b,16)&&D(x+0x5c4))gfx_draw(count,Q(b+8)+(uint64_t)offset*D(x+0x5c4),1);}
void gfx_draw_unsupported(const char *kind){static uint32_t told;if(gfx.on&&told++<8)LOG("graphics: %s is not drawn",kind);}
/* the engine's kClearRenderTarget(context, flags, color, stencil, depth) and kCopyTexture(context, from, to, area), in place of
 * its own (translate.py's HOOKS): those run compute programs */
void hook_clear(Ctx *c){
    uint64_t x=A0;uint32_t flags=A1;float depth;__builtin_memcpy(&depth,c->ymm[0],4);
    if(gfx.on){lock(&gfx_lock);gfx.clears++;begin(CLEAR,64);put(flags);if(flags&1)puts_(A2,4);else{put(0);put(0);put(0);put(0);}put(A3);__builtin_memcpy(record+filled++,&depth,4);
        put_target(Q(x+0x170),1);for(int i=0;i<8;++i)put_target(Q(x+0x130+8*i),0);finish();unlock(&gfx_lock);}
    c->gpr[0]=0;c->gpr[4]+=8;}
void hook_copy(Ctx *c){
    if(gfx.on&&A1&&A2&&A3){lock(&gfx_lock);gfx.copies++;begin(COPY,64);puts_(A1,8);puts_(A2,8);puts_(A3,8);finish();unlock(&gfx_lock);}
    c->gpr[0]=0;c->gpr[4]+=8;}
static void gfx_flip(uint64_t buffer){static uint32_t n;if(++n<5||n%60==0)LOG("frame %d, buffer %x: %d draws so far, %d without a shader",n,buffer,gfx.draws,gfx.no_shader);
    if(gfx.on){lock(&gfx_lock);begin(FLIP,8);put64(buffer);finish();unlock(&gfx_lock);}}

/* a changing sample of some memory: every byte is looked at within `stride` calls, 64 bytes at a time */
typedef uint32_t Lanes __attribute__((vector_size(16),aligned(1)));
EXPORT(sample) uint64_t sample(uint64_t at,uint64_t bytes,uint32_t phase,uint32_t stride){
    Lanes v[4]={{1,2,3,4},{5,6,7,8},{9,10,11,12},{13,14,15,16}};uint64_t n=bytes/64;
    for(uint64_t i=phase%stride;i<n;i+=stride){const Lanes *p=P(at+64*i);for(int k=0;k<4;++k)v[k]=((v[k]^p[k])*0x9e3779b1u)^(v[k]>>15);}
    uint64_t h=bytes;const uint64_t *w=(const uint64_t*)v;for(int k=0;k<8;++k)h=((h^w[k])*UINT64_C(0x9e3779b97f4a7c15))^h>>29;
    for(uint64_t i=64*n;i<bytes;++i)h=((h^LD8(at+i))*UINT64_C(0x9e3779b97f4a7c15))^h>>29;
    return h;}
/* the same for every phase at once, at `out`: what the samples of unchanged memory will be */
EXPORT(sample_all) void sample_all(uint64_t at,uint64_t bytes,uint32_t stride,uint64_t *out){for(uint32_t k=0;k<stride;++k)out[k]=sample(at,bytes,k,stride);}
/* the highest of n indices of `size` bytes, other than the one that cuts a strip; -1: none */
EXPORT(highest) int64_t highest(uint64_t at,uint32_t n,uint32_t size){
    uint32_t most=0;                          /* one more than the highest */
    if(size==2){const uint16_t *p=P(at);uint16_t m=0;for(uint32_t i=0;i<n;++i){uint16_t v=p[i]+1;m=v>m?v:m;}most=m;}
    else{const uint32_t *p=P(at);for(uint32_t i=0;i<n;++i){uint32_t v=p[i]==0xffff?0:p[i]+1;most=v>most?v:most;}}
    return (int64_t)most-1;}
/* memory of the renderer's own, for what it is converting */
EXPORT(gfx_scratch) uint64_t gfx_scratch(uint64_t n){static uint64_t at,size;if(n>size){size=n<(8u<<20)?8u<<20:n;at=(uint64_t)halloc(size);}return at;}
