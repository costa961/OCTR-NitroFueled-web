/* The network of the game's own online mode, for a player who asked for it in the menu: the contracts of the native port
 * (src/runtime_net.c, runtime_http.c, runtime_np_online.c). Everything goes through one worker of the page (web/page/net.mjs)
 * and one WebSocket to the server the page came from (web/tools/online.py), which reaches the game server and the other
 * players there, and nothing else. Without it (net.online 0) the cable is unplugged. Included by boot.c.
 * From here to the worker: records in net.out, {length of what follows the header, what, id}; from it: each socket's ring. */
#pragma once
#define SOCKETS 64
#define RING (1u<<18)
#define OUT (1u<<20)
enum { FRESH, WAITING, OPEN, CLOSED, REFUSED };                    /* a socket's state */
enum { TO_CONNECT=1, TO_SEND, TO_CLOSE, TO_BIND, TO_DATAGRAM, TO_ASK, TO_GO_ON };
/* web/page/net.mjs knows these by their places */
typedef struct { uint32_t used,id,stream,state,nonblock,error,w,r,stuck,ip,port,peer_ip,peer_port,pad; uint64_t ring; } Socket;
typedef struct { uint32_t used,state,status,size,at,method; uint64_t answer; char path[256]; } Asked;
#define ANSWER (1u<<17)
/* what happens to the others: 1 a new friend, 2 a friend came or left, 3 this player takes a friend's invitation */
typedef struct { uint32_t here,what; uint64_t account; char name[24]; } News;
static struct { uint32_t online,w,r,changed,ip,server; uint64_t account,out,sockets,asked; char name[32]; uint64_t news; } net;
static News news[16];
static Socket sockets[SOCKETS]; static Asked questions[32]; static Lock net_lock,out_lock; static uint32_t generations;
EXPORT(network) uint64_t network(void){net.out=(uint64_t)halloc(OUT);net.sockets=(uint64_t)sockets;net.asked=(uint64_t)questions;net.news=(uint64_t)news;
    for(int i=0;i<32;++i)questions[i].answer=(uint64_t)halloc(ANSWER);return (uint64_t)&net;}
static void ring_put(uint64_t ring,uint32_t size,uint32_t at,const void *from,uint32_t n){at&=size-1;uint32_t k=size-at<n?size-at:n;
    __builtin_memcpy(P(ring+at),from,k);__builtin_memcpy(P(ring),(const char*)from+k,n-k);}
static void ring_get(uint64_t ring,uint32_t size,uint32_t at,void *to,uint32_t n){at&=size-1;uint32_t k=size-at<n?size-at:n;
    __builtin_memcpy(to,P(ring+at),k);__builtin_memcpy((char*)to+k,P(ring),n-k);}
static void tell(uint32_t what,uint32_t id,const void *head,uint32_t hn,const void *data,uint32_t n){
    uint32_t h[3]={hn+n,what,id},all=12+hn+n;lock(&out_lock);while(OUT-(net.w-__atomic_load_n(&net.r,5))<all)nap(1000000);
    ring_put(net.out,OUT,net.w,h,12);if(hn)ring_put(net.out,OUT,net.w+12,head,hn);if(n)ring_put(net.out,OUT,net.w+12+hn,data,n);
    __atomic_store_n(&net.w,net.w+all,5);unlock(&out_lock);wake(&net.w,-1);}
static void stir(void){__atomic_fetch_add(&net.changed,1,5);wake(&net.changed,-1);}
/* waits for a change after `seen`, until `end` (0: for ever); 0 when the time is over */
static int stirred(uint32_t seen,uint64_t end){int64_t left=-1;if(end){left=(int64_t)(end-now());if(left<=0)return 0;}sleep_on(&net.changed,seen,left);return 1;}
static uint64_t bad(Ctx *c,int e){self(c)->net_err=e;return E32(-1);}
#define BADF E32(0x80410109)
#define EINVAL_ E32(0x80410116)
static Socket *sock(uint32_t fd){return fd&&fd<=SOCKETS&&__atomic_load_n(&sockets[fd-1].used,5)?&sockets[fd-1]:0;}
static uint32_t held(Socket *s){return __atomic_load_n(&s->w,5)-s->r;}
static int sock_new(int stream,int nonblock){lock(&net_lock);for(int i=0;i<SOCKETS;++i)if(!sockets[i].used){Socket *s=&sockets[i];
        uint64_t ring=s->ring?s->ring:(uint64_t)halloc(RING);*s=(Socket){.id=(++generations<<8)|i,.stream=stream,.nonblock=nonblock,.ring=ring};
        __atomic_store_n(&s->used,1,5);unlock(&net_lock);return i+1;}unlock(&net_lock);return -1;}
static void sock_close(Socket *s){if(s->state)tell(TO_CLOSE,s->id,0,0,0,0);__atomic_store_n(&s->used,0,5);stir();}
static uint32_t sock_state(Socket *s){return __atomic_load_n(&s->state,5);}
static uint32_t settled(Socket *s,uint64_t seconds){uint64_t end=now()+seconds*1000000000;for(;;){uint32_t seen=__atomic_load_n(&net.changed,5),is=sock_state(s);
        if(is!=WAITING)return is;if(!stirred(seen,end)){s->state=REFUSED;s->error=60;return REFUSED;}}}
static void put_address(uint64_t to,uint64_t size,uint32_t ip,uint32_t port){if(to){__builtin_memset(P(to),0,16);ST8(to,16);ST8(to+1,2);ST16(to+2,port);D(to+4)=ip;}if(size)D(size)=16;}

F(net_socket){if(!net.online){self(c)->net_err=51;return E32(0x80410133);}uint32_t type=A2;int fd=sock_new((type&15)==1,!!(type&0x24000000));
    if(fd<0)return bad(c,24);LOG("net: socket %d '%s', type %x",fd,A0?A0:(uint64_t)"",type);return fd;}
F(net_close){Socket *s=sock(A0);if(!s)return BADF;LOG("net: socket %d closed",(uint32_t)A0);sock_close(s);return 0;}
F(net_shutdown){Socket *s=sock(A0);if(!s)return BADF;if(s->state)tell(TO_CLOSE,s->id,0,0,0,0);s->state=CLOSED;stir();return 0;}
static uint32_t bind_(Socket *s){if(s->state==FRESH){s->state=WAITING;tell(TO_BIND,s->id,0,0,0,0);}return settled(s,5);}
F(net_connect){Socket *s=sock(A0);if(!s)return BADF;if(!A1)return EINVAL_;s->peer_port=LD16(A1+2);s->peer_ip=D(A1+4);
    LOG("net: socket %d connects to port %d",(uint32_t)A0,__builtin_bswap16(s->peer_port));if(!s->stream)return bind_(s)==OPEN?0:bad(c,51);
    if(sock_state(s)==OPEN)return bad(c,56);if(sock_state(s)==WAITING)return bad(c,37);
    s->state=WAITING;s->error=0;uint32_t to[2]={s->peer_ip,s->peer_port};tell(TO_CONNECT,s->id,to,8,0,0);if(s->nonblock)return bad(c,36);
    return settled(s,10)==OPEN?0:bad(c,s->error?s->error:61);}
F(net_bind){Socket *s=sock(A0);if(!s)return BADF;if(!A1)return EINVAL_;if(s->stream)return 0;   /* the server's end picks the port */
    if(bind_(s)!=OPEN)return bad(c,48);LOG("net: socket %d bound: asked for %d, got %d",(uint32_t)A0,__builtin_bswap16(LD16(A1+2)),__builtin_bswap16(s->port));return 0;}
/* nobody can call a browser: a socket that listens hears nothing */
F(net_listen){return sock(A0)?0:BADF;} F(net_accept){Socket *s=sock(A0);if(!s)return BADF;if(!s->nonblock)nap(100000000);return bad(c,35);}
static uint64_t send_(Ctx *c,Socket *s,uint64_t data,uint64_t n,uint32_t ip,uint32_t port){
    if(s->stream){uint32_t is=s->nonblock?sock_state(s):settled(s,10);if(is!=OPEN)return bad(c,is==WAITING?35:is==FRESH?57:is==CLOSED?32:54);
        if(n>65536)n=65536;tell(TO_SEND,s->id,0,0,P(data),n);return n;}
    if(!port)return bad(c,39);if(n>2048)return bad(c,40);if(bind_(s)!=OPEN)return bad(c,51);uint32_t to[2]={ip,port};tell(TO_DATAGRAM,s->id,to,8,P(data),n);return n;}
F(net_send){Socket *s=sock(A0);return s?send_(c,s,A1,A2,s->peer_ip,s->peer_port):BADF;}
F(net_sendto){Socket *s=sock(A0);if(!s)return BADF;return A4&&!s->stream?send_(c,s,A1,A2,D(A4+4),LD16(A4+2)):send_(c,s,A1,A2,s->peer_ip,s->peer_port);}
static uint64_t recv_(Ctx *c,Socket *s,uint64_t to,uint64_t n,uint32_t flags,uint64_t from,uint64_t size){
    uint32_t id=s->id,done=0;if(n>1<<30)n=1<<30;
    for(;;){uint32_t seen=__atomic_load_n(&net.changed,5),is=sock_state(s);if(!s->used||s->id!=id)return bad(c,9);
        lock(&net_lock);uint32_t have=held(s),got=0;int some=have>0;
        if(have&&s->stream){got=have<n-done?have:n-done;ring_get(s->ring,RING,s->r,P(to+done),got);if(!(flags&2))__atomic_store_n(&s->r,s->r+got,5);}
        else if(have){uint32_t h[3];ring_get(s->ring,RING,s->r,h,12);got=h[0]<n?h[0]:n;ring_get(s->ring,RING,s->r+12,P(to),got);if(from)put_address(from,size,h[1],h[2]);
            if(!(flags&2))__atomic_store_n(&s->r,s->r+12+h[0],5);}
        unlock(&net_lock);if(some&&__atomic_load_n(&s->stuck,5))tell(TO_GO_ON,s->id,0,0,0,0);
        done+=got;if(some&&(!s->stream||!(flags&0x40)||flags&2||done==n))return done;
        if(!some){if(is==CLOSED)return done;if(is==REFUSED)return bad(c,s->error?s->error:54);if(is==FRESH&&s->stream)return bad(c,57);
            if(s->nonblock||flags&0x80)return done?done:bad(c,35);stirred(seen,0);}}}
F(net_recv){Socket *s=sock(A0);return s?recv_(c,s,A1,A2,A3,0,0):BADF;}
F(net_recvfrom){Socket *s=sock(A0);return s?recv_(c,s,A1,A2,A3,A4,A5):BADF;}
F(net_setsockopt){Socket *s=sock(A0);if(!s)return BADF;if((uint32_t)A2==0x1200)s->nonblock=A3&&D(A3);return 0;}
F(net_getsockopt){Socket *s=sock(A0);if(!s)return BADF;if(!A3||!A4||D(A4)<4)return EINVAL_;uint32_t v=0;
    if((uint32_t)A2==0x1200)v=s->nonblock;else if((uint32_t)A1==0xffff&&(uint32_t)A2==0x1007){v=s->error;s->error=0;}else if((uint32_t)A1==0xffff&&(uint32_t)A2==0x1008)v=s->stream?1:2;
    else if((uint32_t)A1==0xffff&&((uint32_t)A2==0x1001||(uint32_t)A2==0x1002))v=65536;D(A3)=v;D(A4)=4;return 0;}
F(net_getsockname){Socket *s=sock(A0);if(!s)return BADF;put_address(A1,A2,net.ip,s->port);return 0;}
/* waiting for several sockets: events 1 in, 2 out, 4 out too, 8 error */
static struct { uint32_t used,count; struct { uint32_t fd,events; uint64_t ident,data; } on[SOCKETS]; } polls[16];
F(net_epoll_create){(void)c;for(int i=0;i<16;++i){uint32_t z=0;if(__atomic_compare_exchange_n(&polls[i].used,&z,1,0,5,5)){polls[i].count=0;return i+1;}}return bad(c,24);}
F(net_epoll_destroy){uint32_t i=(uint32_t)A0-1;if(i<16)polls[i].used=0;stir();return 0;}
F(net_epoll_control){uint32_t i=(uint32_t)A0-1,op=A1,fd=A2;uint64_t e=A3;if(i>15||!polls[i].used)return BADF;if(op<1||op>3)return EINVAL_;uint64_t r=0;lock(&net_lock);
    uint32_t k=0;while(k<polls[i].count&&polls[i].on[k].fd!=fd)++k;
    if(op==3){if(k<polls[i].count)polls[i].on[k]=polls[i].on[--polls[i].count];else r=bad(c,2);}
    else if(k==polls[i].count&&(op==2||k==SOCKETS))r=bad(c,op==2?2:28);
    else{if(k==polls[i].count)++polls[i].count;polls[i].on[k].fd=fd;polls[i].on[k].events=e?D(e):0;polls[i].on[k].ident=e?Q(e+8):0;polls[i].on[k].data=e?Q(e+16):0;}
    unlock(&net_lock);stir();return r;}
F(net_epoll_wait){uint32_t i=(uint32_t)A0-1;int32_t us=A3;uint64_t end=us<0?0:now()+us*UINT64_C(1000)+1;uint32_t most=A2;
    if(i>15||!polls[i].used)return BADF;
    for(;;){uint32_t seen=__atomic_load_n(&net.changed,5),n=0;lock(&net_lock);
        for(uint32_t k=0;k<polls[i].count&&n<most;++k){Socket *s=sock(polls[i].on[k].fd);if(!s)continue;uint32_t want=polls[i].on[k].events,is=sock_state(s),ev=0;
            if(want&1&&(held(s)||(s->stream&&is==CLOSED)))ev|=1;if(want&6&&(!s->stream||is==OPEN||is==CLOSED))ev|=want&6;if(is==REFUSED)ev|=8;
            if(ev){uint64_t o=A1+24*n++;D(o)=ev;D(o+4)=0;Q(o+8)=polls[i].on[k].ident?polls[i].on[k].ident:polls[i].on[k].fd;Q(o+16)=polls[i].on[k].data;}}
        unlock(&net_lock);if(n)return n;if(!polls[i].used||!stirred(seen,end))return 0;}}
/* names: Demonware's hosts are the game server; no other is known */
static int ends(const char *s,const char *end){uint64_t n=strlen(s),k=strlen(end);return n>=k&&same(s+n-k,end);}
static int number(const char *s,uint32_t *ip){uint32_t v=0;for(int i=0;i<4;++i){uint32_t x=0,d=0;while(*s>='0'&&*s<='9'&&d<3)x=x*10+*s++-'0',++d;if(!d||x>255||*s!=(i<3?'.':0))return 0;++s;v|=x<<8*i;}*ip=v;return 1;}
F(net_resolve){if(!A1||!A2)return EINVAL_;uint32_t ip;const char *name=P(A1);if(net.online&&ends(name,".demonware.net")){D(A2)=net.server;return 0;}
    if(net.online&&number(name,&ip)){D(A2)=ip;return 0;}LOG("net: the host %s is not known here",A1);self(c)->net_err=65;return E32(0x80410141);}
F(net_pton){uint32_t ip;if((uint32_t)A0!=2)return EINVAL_;if(!A1||!A2||!number(P(A1),&ip))return 0;D(A2)=ip;return 1;}
F(net_ntop){if((uint32_t)A0!=2||!A1||!A2||(uint32_t)A3<16)return 0;uint64_t o=A2;for(int i=0;i<4;++i){uint32_t v=LD8(A1+i);if(v>99)ST8(o++,'0'+v/100);if(v>9)ST8(o++,'0'+v/10%10);ST8(o++,'0'+v%10);ST8(o++,i<3?'.':0);}return A2;}
F(netctl_state){if(!A0)return E32(0x80412107);D(A0)=net.online?3:0;return 0;}
F(netctl_info){uint64_t o=A1;if(!o)return E32(0x80412107);if(!net.online)return E32(0x80412108);const char *s=0;char own[16];
    switch((uint32_t)A0){case 1:case 19:D(o)=0;return 0;case 2:__builtin_memset(P(o),0xaa,6);return 0;case 3:D(o)=1500;return 0;case 4:case 11:D(o)=1;return 0;
        case 14:{uint64_t k=0;for(int i=0;i<4;++i){uint32_t v=net.ip>>8*i&255;if(v>99)own[k++]='0'+v/100;if(v>9)own[k++]='0'+v/10%10;own[k++]='0'+v%10;own[k++]=i<3?'.':0;}s=own;break;}
        case 15:s="255.255.255.0";break;case 16:s="127.0.0.1";break;case 17:s="1.1.1.1";break;case 18:s="8.8.8.8";break;}
    __builtin_memset(P(o),0,16);if(s)__builtin_memcpy(P(o),s,strlen(s));return 0;}
F(netctl_nat){if(!A0)return E32(0x80412107);D(A0+4)=0;D(A0+8)=net.online?2:3;D(A0+12)=net.online?net.ip:0;return 0;}
static uint64_t callback4(Ctx *c,uint64_t f,uint64_t a,uint64_t b,uint64_t d,uint64_t e){uint64_t sp=c->gpr[4];c->gpr[4]=(sp-256)&~UINT64_C(15);c->gpr[1]=e;uint64_t r=call(c,f,a,b,d);c->gpr[4]=sp;return r;}
static struct { uint64_t f,arg; uint32_t used,told; } ctl[8];
F(netctl_register){if(!A2)return E32(0x80412107);for(int i=0;i<8;++i){uint32_t z=0;if(__atomic_compare_exchange_n(&ctl[i].used,&z,1,0,5,5)){ctl[i].f=A0;ctl[i].arg=A1;ctl[i].told=0;D(A2)=i+1;return 0;}}return E32(0x80412106);}
F(netctl_unregister){uint32_t i=(uint32_t)A0-1;if(i<8)ctl[i].used=0;return 0;}
F(netctl_check){if(net.online)for(int i=0;i<8;++i)if(ctl[i].used&&ctl[i].f&&!__atomic_exchange_n(&ctl[i].told,1,5))callback4(c,ctl[i].f,3,ctl[i].arg,0,0);return 0;}

/* ---- HTTP, over the sockets above: one connection for each request ---- */
#define ANSWERED 65536
typedef struct { uint32_t used; char host[128]; } Site;
typedef struct { uint32_t used,site,status,headers,size,at,heads; char method[16],path[256],head[4096]; uint64_t answer; } Request;
static Site sites[32]; static Request requests[32];
static Request *request(uint32_t id){return id-1<32&&requests[id-1].used?&requests[id-1]:0;}
static uint32_t add(char *to,uint32_t at,uint32_t size,const char *s){while(*s&&at+1<size)to[at++]=*s++;to[at]=0;return at;}
static uint32_t add_number(char *to,uint32_t at,uint32_t size,uint64_t v){char d[21];int i=20;d[20]=0;do d[--i]='0'+v%10;while(v/=10);return add(to,at,size,d+i);}
static char lower(char x){return x>='A'&&x<='Z'?x+32:x;}
#define NETWORK E32(0x80431063)
F(http_connection){if(!A1)return E32(0x80431077);if(!net.online)return NETWORK;const char *p=P(A1);for(const char *q=p;*q;++q)if(q[0]==':'&&q[1]=='/'&&q[2]=='/'){p=q+3;break;}
    for(int i=0;i<32;++i){uint32_t z=0;if(__atomic_compare_exchange_n(&sites[i].used,&z,1,0,5,5)){int n=0;while(p[n]&&p[n]!='/'&&p[n]!=':'&&n<127){sites[i].host[n]=p[n];++n;}sites[i].host[n]=0;return i+1;}}return NETWORK;}
F(http_connection_delete){uint32_t i=(uint32_t)A0-1;if(i<32)sites[i].used=0;return 0;}
static uint64_t request_new(uint32_t site,const char *method,uint64_t url){if(site-1>=32||!sites[site-1].used)return E32(0x80431077);
    for(int i=0;i<32;++i){uint32_t z=0;Request *r=&requests[i];if(__atomic_compare_exchange_n(&r->used,&z,1,0,5,5)){r->site=site;r->status=r->headers=r->size=r->at=r->heads=0;
        add(r->method,0,16,method);const char *p=url?P(url):"/";for(const char *q=p;*q&&*q!='/';++q)if(q[0]==':'&&q[1]=='/'&&q[2]=='/'){p=q+3;while(*p&&*p!='/')++p;break;}
        add(r->path,0,256,*p?p:"/");r->head[0]=0;if(!r->answer)r->answer=(uint64_t)halloc(ANSWERED);return i+1;}}return E32(0x80431077);}
F(http_request){static const char *const names[]={"GET","POST","HEAD","OPTIONS","PUT","DELETE","TRACE","CONNECT"};return (uint32_t)A1<8?request_new(A0,names[(uint32_t)A1],A2):E32(0x80431077);}
F(http_request2){return A1?request_new(A0,P(A1),A2):E32(0x80431077);}
F(http_request_delete){Request *r=request(A0);if(r)r->used=0;return 0;}
F(http_header){Request *r=request(A0);if(!r||!A1||!A2)return E32(0x80431077);uint32_t n=r->heads;const char *k=P(A1),*v=P(A2);if(n+strlen(k)+strlen(v)+5>sizeof r->head)return E32(0x80431077);
    n=add(r->head,n,4096,k);n=add(r->head,n,4096,": ");n=add(r->head,n,4096,v);r->heads=add(r->head,n,4096,"\r\n");return 0;}
F(http_send){Request *r=request(A0);if(!r||!net.online)return NETWORK;const char *host=sites[r->site-1].host;uint64_t n=A1?A2:0;
    if(!ends(host,".demonware.net")){LOG("http: the host %s is not known here",(uint64_t)host);return NETWORK;}
    int fd=sock_new(1,0);if(fd<0)return NETWORK;Socket *s=sock(fd);uint32_t to[2]={net.server,__builtin_bswap16(8080)};s->state=WAITING;tell(TO_CONNECT,s->id,to,8,0,0);
    if(settled(s,10)!=OPEN){LOG("http: the game server does not answer");sock_close(s);return NETWORK;}
    static Lock l;static char text[8192];lock(&l);uint32_t k=add(text,0,8192,r->method);k=add(text,k,8192," ");k=add(text,k,8192,r->path);
    k=add(text,k,8192," HTTP/1.1\r\nHost: game-server\r\nUser-Agent: CTR-NitroFueled/1.21 PS4\r\nConnection: close\r\nContent-Length: ");k=add_number(text,k,8192,n);
    k=add(text,k,8192,"\r\n");k=add(text,k,8192,r->head);k=add(text,k,8192,"\r\n");tell(TO_SEND,s->id,0,0,text,k);unlock(&l);
    for(uint64_t at=0;at<n;at+=65536)tell(TO_SEND,s->id,0,0,P(A1+at),n-at<65536?n-at:65536);
    uint32_t have=0;uint64_t end=now()+UINT64_C(20000000000);
    for(;;){uint32_t seen=__atomic_load_n(&net.changed,5),is=sock_state(s);uint32_t some=held(s);if(some){if(some>ANSWERED-1-have)some=ANSWERED-1-have;if(!some)break;
            s->nonblock=1;int32_t got=(int32_t)recv_(c,s,r->answer+have,some,0,0,0);if(got<=0)break;have+=got;continue;}
        if(is!=OPEN||!stirred(seen,end))break;}
    sock_close(s);ST8(r->answer+have,0);const char *a=P(r->answer);uint32_t body=0;for(uint32_t i=0;i+3<have&&!body;++i)if(a[i]=='\r'&&a[i+1]=='\n'&&a[i+2]=='\r'&&a[i+3]=='\n')body=i+4;
    if(!body)return NETWORK;r->headers=body;r->size=have-body;r->at=0;r->status=0;uint32_t i=0;while(a[i]&&a[i]!=' ')++i;for(++i;a[i]>='0'&&a[i]<='9';++i)r->status=r->status*10+a[i]-'0';
    LOG("http: %s %s -> %d, %d bytes",(uint64_t)r->method,(uint64_t)r->path,r->status,r->size);return 0;}
F(http_status){Request *r=request(A0);if(!r)return NETWORK;if(A1)D(A1)=r->status;return 0;}
F(http_length){Request *r=request(A0);if(!r)return NETWORK;if(A1)D(A1)=0;if(A2)Q(A2)=r->size;return 0;}
F(http_read){Request *r=request(A0);if(!r||!A1)return NETWORK;uint64_t n=r->size-r->at;if(n>A2)n=A2;__builtin_memcpy(P(A1),P(r->answer+r->headers+r->at),n);r->at+=n;return n;}
F(http_headers){Request *r=request(A0);if(!r)return NETWORK;if(A1)Q(A1)=r->answer;if(A2)Q(A2)=r->headers;return 0;}
/* one header's value inside all of them; answers where the next line starts */
F(http_parse){const char *b=P(A0),*name=P(A2);uint64_t n=A1;if(!A0)return E32(0x80432060);if(!A2||!A3||!A4||!*name||n>1<<20)return E32(0x804321fe);uint64_t k=strlen(name);
    for(uint64_t i=0;i+k<n;++i){if(i&&b[i-1]!='\n')continue;uint64_t j=0;while(j<k&&lower(b[i+j])==lower(name[j]))++j;if(j<k||b[i+k]!=':')continue;
        uint64_t from=i+k+1;while(from<n&&(b[from]==' '||b[from]=='\t'))++from;uint64_t e=from;while(e<n&&b[e]!='\n')++e;uint64_t to=e;while(to>from&&b[to-1]=='\r')--to;
        Q(A3)=to>from?A0+from:0;Q(A4)=to-from;return to>from?(e<n?e+1:n):0;}
    return E32(0x80432025);}
F(http_escape){static const char hex[]="0123456789ABCDEF";if(!A3)return E32(-1);uint64_t n=0;for(int pass=0;pass<2;++pass){uint64_t o=A0;n=0;for(const uint8_t *p=P(A3);*p;++p){
        int plain=(*p>='0'&&*p<='9')||((*p|32)>='a'&&(*p|32)<='z')||*p=='-'||*p=='_'||*p=='.'||*p=='~';if(pass){if(plain)ST8(o+n,*p);else{ST8(o+n,'%');ST8(o+n+1,hex[*p>>4]);ST8(o+n+2,hex[*p&15]);}}n+=plain?1:3;}
        if(!pass){if(A1)Q(A1)=n+1;if(!A0)return 0;if(A2<n+1)return E32(-1);}}ST8(A0+n,0);return 0;}

/* ---- the player's account: signed in under the name of the menu ---- */
#define OUT_ E32(0x80550006)
#define ARGUMENT E32(0x80550003)
static void signed_name(uint64_t to,uint64_t size){if(net.online&&size>strlen(net.name))__builtin_memcpy(P(to),net.name,strlen(net.name)+1);}
F(np_state){if(!A1)return ARGUMENT;D(A1)=net.online?2:1;return 0;}
F(np_online_id){if(!A1)return ARGUMENT;if(!net.online)return OUT_;__builtin_memset(P(A1),0,20);__builtin_memcpy(P(A1),net.name,16);return 0;}
F(np_id){if(!A1)return ARGUMENT;if(!net.online)return OUT_;__builtin_memset(P(A1),0,36);__builtin_memcpy(P(A1),net.name,16);return 0;}
F(np_account){if(!A1)return ARGUMENT;if(!net.online)return OUT_;Q(A1)=net.account;return 0;}
F(np_user_of){if(!A1)return ARGUMENT;if(!net.online)return OUT_;if(A0==net.account){D(A1)=1;return 0;}D(A1)=~0u;return E32(0x80550005);}
F(np_plus){if(A2){__builtin_memset(P(A2),0,33);ST8(A2,net.online);}return net.online?0:OUT_;}
F(np_available){(void)c;return net.online?0:OUT_;}
F(np_parental){if(A2)ST8(A2,21);if(A3)__builtin_memset(P(A3),0,3);return net.online?0:OUT_;}
F(np_poll){if(!A1)return ARGUMENT;D(A1)=net.online?0:(uint32_t)OUT_;return 0;}
F(np_presence){if(A1)D(A1)=net.online;return 0;}
F(np_compare){if(!A0||!A1)return ARGUMENT;for(int i=0;i<16;++i)if(LD8(A0+i)!=LD8(A1+i))return E32(0x80550609);return 0;}
F(np_token){if(!A2)return ARGUMENT;if(!net.online)return OUT_;__builtin_memcpy(P(A2),net.name,32);return 0;}   /* a text of up to 4096 letters */
F(np_code){if(!A2)return ARGUMENT;if(!net.online)return OUT_;__builtin_memcpy(P(A2),"AUTH_CODE",10);return 0;}
static struct { uint64_t f,arg; uint32_t due; } np_told[2];           /* the program's callback; the toolkit's */
static uint64_t np_listen(Ctx *c,int i){if(!A0)return ARGUMENT;np_told[i].f=A0;np_told[i].arg=A1;__atomic_store_n(&np_told[i].due,net.online,5);return 0;}
F(np_callback){return np_listen(c,0);} F(np_callback_toolkit){return np_listen(c,1);}
F(np_callback_off){if(np_told[0].f==A0)np_told[0].f=0;return 0;} F(np_callback_toolkit_off){if(np_told[1].f==A0)np_told[1].f=0;return 0;}
static void news_told(Ctx *c);
F(np_check){if(!net.online)return 0;news_told(c);if(np_told[1].f&&__atomic_exchange_n(&np_told[1].due,0,5))callback4(c,np_told[1].f,1,2,np_told[1].arg,0);
    if(np_told[0].f&&__atomic_exchange_n(&np_told[0].due,0,5)){static uint8_t id[40];__builtin_memcpy(id,net.name,16);callback4(c,np_told[0].f,1,2,(uint64_t)id,np_told[0].arg);}return 0;}
F(np_sign_out_always){(void)c;return OUT_;}
static uint64_t dialog_open(int i);
/* push events: a filter is a list of types (88 bytes each, the name first), a listener has one filter */
static struct { uint32_t used,count; char types[8][65]; } filters[16]; static struct { uint64_t f,arg; uint32_t used,context,filter; } listeners[16];
static struct { char name[24]; uint64_t account,until,next; } invited; static Lock invited_lock;
F(push_filter){for(int i=0;i<16;++i){uint32_t z=0;if(__atomic_compare_exchange_n(&filters[i].used,&z,1,0,5,5)){uint32_t n=A5<8?A5:8;
        for(uint32_t k=0;k<n;++k)add(filters[i].types[k],0,65,P(A4+88*k));filters[i].count=A4?n:0;return i+1;}}return NETWORK;}
F(push_filter_off){uint32_t i=(uint32_t)A1-1;if(i<16)filters[i].used=0;return 0;}
F(push_listen){if(!A2)return ARGUMENT;for(int i=0;i<16;++i){uint32_t z=0;if(__atomic_compare_exchange_n(&listeners[i].used,&z,1,0,5,5)){
        listeners[i].arg=A3;listeners[i].context=A0;listeners[i].filter=A1;__atomic_store_n(&listeners[i].f,A2,5);return i+1;}}return NETWORK;}
F(push_listen_off){uint32_t i=(uint32_t)A1-1;if(i<16){listeners[i].f=0;listeners[i].used=0;}return 0;}
static void push(Ctx *c,const char *type,const News *n){for(int i=0;i<16;++i){uint64_t f=__atomic_load_n(&listeners[i].f,5);uint32_t k=listeners[i].filter-1,wants=0;if(!listeners[i].used||!f||k>15)continue;
        for(uint32_t t=0;t<filters[k].count;++t)wants|=same(filters[k].types[t],type);if(!wants)continue;
        /* the callback has fourteen arguments: context, listener, service, label, to, its name, | from, its name, type, data, length, more data, its count, the listener's own */
        uint64_t sp=c->gpr[4],o=(sp-1024)&~UINT64_C(15),x=o+128;__builtin_memset(P(x),0,512);Q(x)=net.account;__builtin_memcpy(P(x+16),net.name,16);
        Q(x+40)=n->account;D(x+48)=1;__builtin_memcpy(P(x+56),n->name,16);__builtin_memcpy(P(x+80),type,strlen(type));D(x+8)=1;
        uint64_t e=x+160,t1=x+288,t2=x+384;__builtin_memcpy(P(e),"trigger",7);uint32_t a=add(P(t1),0,96,"{\"friend\":\"");a=add(P(t1),a,96,n->name);a=add(P(t1),a,96,"\",\"event\":\"add\"}");Q(e+0x28)=t1;Q(e+0x30)=a;
        __builtin_memcpy(P(e+0x38),"additionalTrigger",17);a=add(P(t2),0,96,"{\"friendAccountId\":\"");a=add_number(P(t2),a,96,n->account);a=add(P(t2),a,96,"\",\"event\":\"add\"}");Q(e+0x60)=t2;Q(e+0x68)=a;
        Q(o)=x+40;Q(o+8)=x+56;Q(o+16)=x+80;Q(o+24)=x+508;Q(o+32)=0;Q(o+40)=e;Q(o+48)=n->what==1?2:0;Q(o+56)=listeners[i].arg;
        c->gpr[4]=o;c->gpr[1]=0;c->gpr[8]=x;c->gpr[9]=x+16;call(c,f,listeners[i].context,i+1,0);c->gpr[4]=sp;}}
static void news_told(Ctx *c){static uint32_t at;static Lock l;for(;;){lock(&l);News *slot=&news[at&15],n;if(!__atomic_load_n(&slot->here,5)){unlock(&l);return;}
        n=*slot;__atomic_store_n(&slot->here,0,5);++at;unlock(&l);
        if(n.what==3){lock(&invited_lock);__builtin_memcpy(invited.name,n.name,24);invited.account=n.account;invited.next=0;invited.until=now()+UINT64_C(60000000000);unlock(&invited_lock);LOG("net: the invitation of %s is taken",(uint64_t)n.name);}
        else{LOG("net: news of %s (%d)",(uint64_t)n.name,n.what);if(n.what==1)push(c,"np:service:friendlist:friend",&n);push(c,"np:service:presence:onlineStatus",&n);}}}
/* an invitation taken is a system event; the program drops it while it is busy, so it comes again until the program asks for that session */
#define SESSION "cusa13795-session-"
static int invitation_due(void){return invited.until>now()&&now()>=invited.next;}
F(system_status){if(!A0)return E32(0x80a10003);__builtin_memset(P(A0),0,12);D(A0)=invitation_due();return 0;}
F(system_event){uint64_t o=A0;if(!o)return E32(0x80a10003);lock(&invited_lock);if(!invitation_due()){unlock(&invited_lock);return E32(0x80a10004);}invited.next=now()+UINT64_C(4000000000);
    __builtin_memset(P(o),0,180);D(o)=0x10000002;o+=4;add(P(o),add(P(o),0,46,SESSION),46,invited.name);add(P(o+0x30),add(P(o+0x30),0,61,"inv-"),61,invited.name);D(o+0x70)=1;
    __builtin_memcpy(P(o+0x78),net.name,16);D(o+0x8c)=1;__builtin_memcpy(P(o+0x90),invited.name,16);__builtin_memcpy(P(o+0xa8),&invited.account,8);unlock(&invited_lock);return 0;}
static void session_asked(const char *path){if(!invited.until)return;const char *p="/v1/sessions/" SESSION;while(*p&&*p==*path)++p,++path;if(*p)return;const char *n=invited.name;while(*n&&*n==*path)++n,++path;if(!*n)invited.until=0;}
/* the program's button to invite: every friend who is here and not yet in the session (the server knows) */
F(invite_dialog_open){if(net.online)tell(TO_ASK,31,(uint32_t[2]){1,3},8,"/v1/sessions/invitations",24);return dialog_open(7);}

/* ---- the console's web services (friends, profiles, sessions): web/tools/online.py answers them ---- */
static Asked *question(uint64_t id){return id-1<32&&questions[id-1].used?&questions[id-1]:0;}
F(web_request){if(!A2)return ARGUMENT;for(int i=0;i<32;++i){uint32_t z=0;Asked *q=&questions[i];if(__atomic_compare_exchange_n(&q->used,&z,1,0,5,5)){
        q->state=q->size=q->at=0;q->status=200;q->method=A3;add(q->path,0,256,P(A2));if(A5)Q(A5)=i+1;return 0;}}return NETWORK;}
static int web_answered(uint64_t id){Asked *q=question(id);if(!q||!net.online)return 0;if(!q->state){session_asked(q->path);static uint32_t rounds;uint32_t round=__atomic_add_fetch(&rounds,1,5)<<8|2;
        __atomic_store_n(&q->state,round,5);tell(TO_ASK,(uint32_t)id-1,(uint32_t[2]){q->method,round},8,q->path,strlen(q->path));
        uint64_t end=now()+UINT64_C(10000000000);for(;;){uint32_t seen=__atomic_load_n(&net.changed,5);if(__atomic_load_n(&q->state,5)!=round)break;if(!stirred(seen,end)){q->state=0;return 0;}}
        LOG("web: %s -> %d, %d bytes",(uint64_t)q->path,q->status,q->size);}return 1;}
F(web_send){return web_answered(A0)?0:NETWORK;}
F(web_send2){if(!web_answered(A0))return NETWORK;if(A3){Asked *q=question(A0);D(A3)=q->status;Q(A3+24)=q->size;}return 0;}
F(web_read){Asked *q=question(A0);if(!q||!A1)return 0;uint64_t n=q->size-q->at;if(n>A2)n=A2;__builtin_memcpy(P(A1),P(q->answer+q->at),n);q->at+=n;return n;}
F(web_status){Asked *q=question(A0);if(A1)D(A1)=q?q->status:200;return 0;}
F(web_delete){Asked *q=question(A0);if(q)q->used=0;return 0;}
F(web_header_value){if(A2&&A3)ST8(A2,0);return 0;} F(web_header_length){if(A2)Q(A2)=0;return 0;}
F(web_np_id){if(!A1)return ARGUMENT;__builtin_memset(P(A1),0,32);if(!A0)return 0;static const char *const keys_[]={"\"onlineId\"","\"npId\""};
    for(int k=0;k<2;++k)for(const char *p=P(A0);*p;++p){const char *q=p,*w=keys_[k];while(*w&&*q==*w)++q,++w;if(*w)continue;while(*q==' '||*q==':')++q;if(*q++!='"')continue;
        for(int n=0;n<15&&q[n]&&q[n]!='"';++n)ST8(A1+n,q[n]);return 0;}return 0;}
F(pool_stats){if(A1)__builtin_memset(P(A1),0,32);return 0;}
/* voice: ports without sound */
F(voice_port){if(!A1)return E32(0x8029000b);D(A1)=new_id(c);return 0;} F(voice_read){if(A2)D(A2)=0;return 0;}
F(voice_info){if(!A1)return E32(0x8029000b);__builtin_memset(P(A1),0,40);return 0;}
F(result_4){if(A0)__builtin_memset(P(A0),0,4);return 0;} F(result_8){if(A0)__builtin_memset(P(A0),0,8);return 0;} F(result_16){if(A0)__builtin_memset(P(A0),0,16);return 0;}

/* ---- calendar: ticks are microseconds since the year 1 (src/runtime_rtc.c). A date: year, month, day, hour, minute, second (2 bytes each), microseconds ---- */
#define EPOCH UINT64_C(62135596800000000)
static int64_t days_before(int64_t y,int64_t m,int64_t d){y-=m<=2;int64_t e=y/400,n=y-e*400,k=(153*(m+(m>2?-3:9))+2)/5+d-1;return e*146097+n*365+n/4-n/100+k-306;}
F(rtc_set_tick){uint64_t o=A0;if(!o||!A1)return E32(0x80b50002);uint64_t t=Q(A1),us=t%UINT64_C(86400000000);int64_t z=t/UINT64_C(86400000000)+306,e=z/146097,n=z-e*146097,
    y=(n-n/1460+n/36524-n/146096)/365,k=n-(365*y+y/4-y/100),m=(5*k+2)/153;ST16(o+4,k-(153*m+2)/5+1);m=m<10?m+3:m-9;ST16(o+2,m);ST16(o,y+e*400+(m<=2));
    ST16(o+6,us/UINT64_C(3600000000));ST16(o+8,us/60000000%60);ST16(o+10,us/1000000%60);D(o+12)=us%1000000;return 0;}
F(rtc_seconds){uint64_t i=A0;if(!i||!A1)return E32(0x80b50002);uint32_t y=LD16(i),m=LD16(i+2),d=LD16(i+4),h=LD16(i+6),n=LD16(i+8),s=LD16(i+10);
    if(y<1||y>9999)return E32(0x80b50008);if(m<1||m>12)return E32(0x80b50009);if(d<1||d>31)return E32(0x80b5000a);if(h>23)return E32(0x80b5000b);if(n>59)return E32(0x80b5000c);if(s>59)return E32(0x80b5000d);
    int64_t t=(days_before(y,m,d)*86400+h*3600+n*60+s)-(int64_t)(EPOCH/1000000);Q(A1)=t<0?0:t;return 0;}
F(rtc_parse){if(!A0||!A1)return E32(0x80b50002);__builtin_memset(P(A0),0,16);const char *p=P(A1);int k=0;   /* 2026-12-29T10:20:30, or with / and a space */
    for(;k<6;++k){if(*p<'0'||*p>'9')break;uint32_t v=0;while(*p>='0'&&*p<='9')v=v*10+*p++-'0';ST16(A0+2*k,v);if(!*p){++k;break;}++p;}return k<3?E32(0x80b50003):0;}
