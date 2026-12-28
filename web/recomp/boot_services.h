/* System services of a console without network, with one user (1) who is not signed in: the contracts of the native
 * port (src/runtime_services.c, runtime_json2.c, runtime_rtc.c). Included by boot.c. */
#pragma once
#define E32(n) ((uint64_t)(uint32_t)(n))
F(new_id){(void)c;static uint32_t ids;return __atomic_add_fetch(&ids,1,5);}
/* users and the system */
/* the page writes this before the first thread starts: 0 language, 1 screen refreshes for each frame, 2 to 8 and 10 changes to the program
 * (options.py), 9 the console is a PS4 Pro, which draws in the size asked for */
volatile uint32_t settings[16]={1,1};
EXPORT(settings_at) uint64_t settings_at(void){return (uint64_t)settings;}
F(neo_mode){(void)c;return settings[9];}
/* the page writes this, for each of four players: buttons as the console's bits, the four stick bytes, the two trigger bytes, and whether
 * there is such a player: the first always, the others while they have a controller */
static volatile uint32_t pad_now[4][4]={{0,0x80808080,0,1},{0,0x80808080,0,0},{0,0x80808080,0,0},{0,0x80808080,0,0}};
static uint32_t there(int user){return user==1||(user>1&&user<=4&&pad_now[user-1][3]);}
F(user_initial){if(!A0)return E32(0x80960005);D(A0)=1;return 0;}
F(user_list){if(!A0)return E32(0x80960005);int n=0;for(int u=1;u<=4;++u)if(there(u))D(A0+4*n++)=u;while(n<4)D(A0+4*n++)=~0u;return 0;}
F(user_name){static const char name[]="Player 1";uint32_t u=A0;if(u<1||u>4||!A1)return E32(0x80960005);if(A2<sizeof name)return E32(0x8096000a);
    __builtin_memcpy(P(A1),name,sizeof name);ST8(A1+7,'0'+u);return 0;}
/* who came or went since the program last asked */
F(user_event){static uint32_t told;static Lock l;if(!A0)return E32(0x80960005);uint32_t r=E32(0x80960007);lock(&l);
    for(int u=1;u<=4;++u)if((told>>u&1)!=there(u)){told^=1u<<u;D(A0)=!(told>>u&1);D(A0+4)=u;r=0;break;}unlock(&l);return r;}
F(system_param){if(!A1)return E32(0x80a10003);uint32_t v;switch((uint32_t)A0){   /* times: UTC */
    case 1:v=settings[0];break;case 2:case 3:case 1000:v=1;break;case 4:case 5:case 7:v=0;break;default:STOP("system parameter %d",A0);}D(A1)=v;return 0;}
F(system_status){if(!A0)return E32(0x80a10003);__builtin_memset(P(A0),0,12);return 0;}
F(system_event){return A0?E32(0x80a10004):E32(0x80a10003);}
/* network: the cable is unplugged */
static int32_t net_error;
F(net_errno){(void)c;return (uint64_t)&net_error;}
F(net_swap16){return __builtin_bswap16((uint16_t)A0);} F(net_swap32){return __builtin_bswap32((uint32_t)A0);}
F(net_unreachable){(void)c;net_error=51;return E32(0x80410133);}
F(net_epoll_wait){int32_t us=(int32_t)A3;if(us>0)nap(us*UINT64_C(1000));return 0;}
F(netctl_state){if(!A0)return E32(0x80412107);D(A0)=0;return 0;} F(netctl_info){return A1?E32(0x80412108):E32(0x80412107);}
F(netctl_register){if(!A2)return E32(0x80412107);D(A2)=new_id(c);return 0;}
F(http_network){(void)c;return E32(0x80431063);}
F(np_state){if(!A1)return E32(0x80550003);D(A1)=1;return 0;}       /* signed out */
F(np_signed_out){(void)c;return E32(0x80550006);}
/* the whole package is installed, no disc */
F(playgo_open){if(!A0)return E32(0x80b2000a);D(A0)=1;return 0;}
F(playgo_locus){if(!A1||!A3)return E32(0x80b2000a);if(!(uint32_t)A2)return E32(0x80b2000b);__builtin_memset(P(A3),3,(uint32_t)A2);return 0;}
F(playgo_todo){if(!A1||!A3)return E32(0x80b2000a);D(A3)=0;return 0;}
static uint32_t install_speed=2;
F(playgo_set_speed){if((uint32_t)A1>2)return E32(0x80b20002);install_speed=A1;return 0;} F(playgo_speed){if(!A1)return E32(0x80b2000a);D(A1)=install_speed;return 0;}
F(playgo_progress){if(!A1||!A3)return E32(0x80b2000a);if(!(uint32_t)A2)return E32(0x80b2000b);Q(A3)=Q(A3+8)=(uint32_t)A2*UINT64_C(65536);return 0;}
F(playgo_eta){if(!A1||!A3)return E32(0x80b2000a);if(!(uint32_t)A2)return E32(0x80b2000b);Q(A3)=0;return 0;}
F(shareplay_info){if(!A0)return E32(0x80b10003);__builtin_memset(P(A0),0,48);return 0;}
F(disc_no_map){(void)c;return E32(0x81100004);} F(audio_in){(void)c;return E32(0x80260109);}
/* sce::Json::MemAllocator is a base class whose virtual functions the program overrides: these must never run */
F(json_allocator){static uint64_t table[7];if(A0)Q(A0)=(uint64_t)(table+2);return 0;}
F(rtc_tick){if(!A0)return E32(0x80b50002);Q(A0)=UINT64_C(62135596800000000)+(uint64_t)host_now(1)/1000;return 0;}
F(rtc_resolution){(void)c;return 1000000;}

/* the package's own parameters: SKU (3, the full game), then the four of param.sfo; no add-ons */
F(content_init){if(!A0||!A1)return E32(0x80d90002);__builtin_memset(P(A1),0,40);return 0;}
F(content_param){if((uint32_t)A0>4||!A1)return E32(0x80d90002);D(A1)=APP_PARAMS[(uint32_t)A0];return 0;}
/* the add-ons (DLC) the user has: their 16-letter labels one after the other in /addons.bin, which the page writes; what
   they unlock is in the game itself (src/runtime_content.c) */
F(content_list){
    if((!A1||!(uint32_t)A2)&&!A3)return E32(0x80d90002);
    static char labels[64*16];int fd=host_open("/addons.bin",0,0);int64_t n=0;if(fd>=0){n=host_read(fd,(uint64_t)labels,sizeof labels,0);host_close(fd);}
    uint32_t have=n<0?0:n/16;if(A1&&(uint32_t)A2){if(have>(uint32_t)A2)have=A2;
        for(uint32_t i=0;i<have;++i){uint64_t o=A1+24*i;__builtin_memset(P(o),0,24);__builtin_memcpy(P(o),labels+16*i,16);D(o+20)=4;}} /* 4: installed */
    LOG("add-ons: %d",have);if(A3)D(A3)=have;return 0;}
/* saves: /savedata/1/<title>/<name>, with <name>.sce_sys/param.bin beside it, as the native port keeps them */
#define SAVES "/savedata/1/" TITLE_ID "/"
static Lock save_lock;
static int join_(char *o,uint64_t name,const char *end){int n=0;for(const char *p=SAVES;*p;)o[n++]=*p++;int k=0;
    for(;k<32&&LD8(name+k);++k){char ch=LD8(name+k);if(ch=='/'||ch=='\\'||(ch=='.'&&!k))return 0;o[n++]=ch;}for(;*end;)o[n++]=*end++;o[n]=0;return k>0&&k<32;}
static int folder(const char *p){double d[3];return !host_stat(p,-1,d)&&d[0];}
static void save_param(const char *path,uint64_t at,int write){int fd=host_open(path,write?0x601:0,0644);if(!write)__builtin_memset(P(at),0,1328);
    if(fd<0){if(write)STOP("cannot write a save's parameters");return;}if(write)host_write(fd,at,1328,0);else host_read(fd,at,1328,0);host_close(fd);}
static int save_slot(uint64_t point){if(!point)return -1;for(int i=0;i<16;++i)if(mounts[i][0]&&LD8(point+9)==(i<10?'0'+i:'1')&&LD8(point+10)==(i<10?0:'0'+i-10))return i;return -1;}
F(save_mount){uint64_t m=A0,o=A1;char dir[64],sys[80],file_[96];if(!m||!o||!Q(m+8)||!join_(dir,Q(m+8),""))return E32(0x809f0000);
    join_(sys,Q(m+8),".sce_sys");join_(file_,Q(m+8),".sce_sys/param.bin");uint32_t mode=D(m+24);int is=folder(dir);
    if((mode&4)&&is)return E32(0x809f0007);if(!(mode&36)&&!is)return E32(0x809f0008);
    lock(&save_lock);int s=-1;for(int i=15;i>=0;--i){if(!mounts[i][0])s=i;else if(same(mounts[i],dir)){unlock(&save_lock);return E32(0x809f000d);}}
    if(s<0){unlock(&save_lock);return E32(0x809f000c);}
    if(!is){host_path(6,dir,0,0);host_path(6,sys,0,0);uint64_t p=(uint64_t)halloc(1328);save_param(file_,p,1);}
    for(int i=0;i<64;++i)mounts[s][i]=dir[i];unlock(&save_lock);
    __builtin_memset(P(o),0,64);__builtin_memcpy(P(o),"/savedata",9);if(s>9)ST8(o+9,'1');ST8(o+9+(s>9),'0'+s%10);D(o+28)=!is;
    LOG("save %s mounted at %s",(uint64_t)dir,o);return 0;}
F(save_umount){int s=save_slot(A0);if(s<0)return E32(0x809f0008);mounts[s][0]=0;return 0;}
static int save_file(int s,char *o,const char *end){int n=0;while(mounts[s][n]){o[n]=mounts[s][n];++n;}for(;*end;)o[n++]=*end++;o[n]=0;return n;}
F(save_set_param){int s=save_slot(A0);if(s<0)return E32(0x809f0004);if(!A2)return E32(0x809f0000);char f[96];save_file(s,f,".sce_sys/param.bin");
    static const uint32_t at[]={0,0,128,256,1280},size[]={1328,128,128,1024,4};uint32_t k=A1;if(k>4||((k==0||k==4)&&A3<size[k]))return E32(0x809f0000);
    lock(&save_lock);static uint8_t p[1328];save_param(f,(uint64_t)p,0);uint64_t n=A3<size[k]?A3:size[k];
    if(k>0&&k<4)__builtin_memset(p+at[k],0,size[k]);__builtin_memcpy(p+at[k],P(A2),k>0&&k<4&&n==size[k]?n-1:n);save_param(f,(uint64_t)p,1);unlock(&save_lock);return 0;}
F(save_get_param){int s=save_slot(A0);if(s<0)return E32(0x809f0004);if(!A2)return E32(0x809f0000);char f[96];save_file(s,f,".sce_sys/param.bin");
    static const uint32_t at[]={0,0,128,256,1280},size[]={1328,128,128,1024,4};uint32_t k=A1;if(k>4||A3<size[k])return E32(0x809f0000);
    lock(&save_lock);static uint8_t p[1328];save_param(f,(uint64_t)p,0);__builtin_memcpy(P(A2),p+at[k],size[k]);unlock(&save_lock);if(A4)Q(A4)=size[k];return 0;}
F(save_icon){int s=save_slot(A0);if(s<0)return E32(0x809f0004);if(!A1||!Q(A1))return E32(0x809f0000);char f[96];save_file(s,f,".sce_sys/icon0.png");
    int fd=host_open(f,0x601,0644);if(fd<0)return E32(0x809f000b);host_write(fd,Q(A1),Q(A1+16),0);host_close(fd);return 0;}
static int like(const char *s,const char *p){if(!*p)return !*s;if(*p=='%'){for(;;++s){if(like(s,p+1))return 1;if(!*s)return 0;}}return *s&&(*p=='_'||*p==*s)&&like(s+1,p+1);}
F(save_search){uint64_t q=A0,o=A1;if(!q||!o)return E32(0x809f0000);if(D(q+24)&&D(q+24)!=2)LOG("saves: sorted by name, not by key %d",D(q+24));
    lock(&save_lock);static char names[65536];int64_t n=host_list(SAVES,(uint64_t)names,sizeof names);uint32_t hits=0,set=0,room=D(o+16);
    for(int64_t i=0;i<n;){char *e=names+i,sys[80];int k=0;while(e[k+1])++k;i+=k+2;if(e[0]!='d'||k>31||!join_(sys,(uint64_t)(e+1),".sce_sys")||!folder(sys))continue;
        if(Q(q+16)&&LD8(Q(q+16))&&!like(e+1,P(Q(q+16))))continue;++hits;if(set>=room)continue;
        if(Q(o+8)){__builtin_memset(P(Q(o+8)+32*set),0,32);__builtin_memcpy(P(Q(o+8)+32*set),e+1,k);}
        if(Q(o+24)){char f[96];join_(f,(uint64_t)(e+1),".sce_sys/param.bin");save_param(f,Q(o+24)+1328*set,0);}
        if(Q(o+32)){uint64_t z=Q(o+32)+48*set;__builtin_memset(P(z),0,48);Q(z)=32768;Q(z+8)=16384;}++set;}
    unlock(&save_lock);D(o)=hits;D(o+20)=set;return 0;}
/* a standard controller for each player; the handle is the player's number */
EXPORT(pad) uint64_t pad(void){return (uint64_t)pad_now;}
F(pad_open){uint32_t u=A0;return u>=1&&u<=4&&!(uint32_t)A2?u:E32(0x80920001);}
F(pad_state){uint32_t u=A0;if(u<1||u>4)return E32(0x80920003);uint64_t o=A1;if(!o)return E32(0x80920001);volatile uint32_t *w=pad_now[u-1];uint32_t is=there(u);
    __builtin_memset(P(o),0,120);D(o)=is?w[0]:0;D(o+4)=is?w[1]:0x80808080;ST16(o+8,is?w[2]:0);
    *(float*)P(o+24)=1;*(float*)P(o+32)=-1;ST8(o+76,is);Q(o+80)=now()/1000;ST8(o+104,is);return 0;}
F(pad_info){uint32_t u=A0;if(u<1||u>4)return E32(0x80920003);uint64_t o=A1;if(!o)return E32(0x80920001);__builtin_memset(P(o),0,28);*(float*)P(o)=44.86f;
    ST16(o+4,1920);ST16(o+6,943);ST8(o+8,2);ST8(o+9,2);ST8(o+11,1);ST8(o+12,there(u));return 0;}
/* sound: the ports keep the console's pace; web/page/sound.mjs plays what they leave in `heard`, folded to stereo as the
 * native port does (src/runtime_audio.c) */
#define HEARD 16384
static struct { uint32_t used,frames,channels,real; int32_t volume[8]; uint64_t due; } sound[25];
static struct { uint32_t used,written,read,playing; uint64_t ring; } heard[25];
EXPORT(audio) uint64_t audio(void){return (uint64_t)heard;}
static void hear(int i,uint64_t data){uint32_t n=sound[i].frames,k=sound[i].channels,w=heard[i].written;float *ring=P(heard[i].ring),g[8];
    for(uint32_t c=0;c<k;++c)g[c]=sound[i].volume[c]/32768.0f;
    for(uint32_t f=0;f<n;++f){float s[8];for(uint32_t c=0;c<k;++c){uint64_t j=(uint64_t)f*k+c;s[c]=(sound[i].real?((float*)P(data))[j]:((int16_t*)P(data))[j]/32768.0f)*g[c];}
        float *o=ring+(w+f)%HEARD*2;
        if(k==8){o[0]=s[0]+0.7071f*(s[2]+s[4]+s[6]);o[1]=s[1]+0.7071f*(s[2]+s[5]+s[7]);}else{o[0]=s[0];o[1]=s[k>1];}}
    __atomic_store_n(&heard[i].written,w+n,5);}
F(audio_open){static const uint8_t channels[8]={1,2,8,1,2,8,8,8},first[5]={0,8,9,13,17},last[5]={7,8,12,16,20};uint32_t type=A1,n=A3,format=A5&255;
    if(!n||n>2048||(n&255))return E32(0x80260006);if((uint32_t)A4!=48000)return E32(0x80260007);if(format>7)return E32(0x80260008);
    int a=type<5?first[type]:type==126?21:type==127?23:-1,b=type<5?last[type]:a+1;if(a<0)return E32(0x8026000a);
    for(int i=a;i<=b;++i){uint32_t z=0;if(__atomic_compare_exchange_n(&sound[i].used,&z,1,0,5,5)){sound[i].frames=n;sound[i].channels=channels[format];sound[i].real=format>=3&&format!=6;sound[i].due=0;for(int v=0;v<8;++v)sound[i].volume[v]=32768;
        if(!heard[i].ring)heard[i].ring=(uint64_t)halloc(HEARD*8);__atomic_store_n(&heard[i].used,1,5);
        LOG("sound port %d: %d channels, %d frames",i,channels[format],n);return type<<16|i|0x20000000;}}return E32(0x80260005);}
static int audio_port(uint32_t h){int i=h&255;return (h&0x3f000000)==0x20000000&&i<25&&sound[i].used?i:-1;}
F(audio_close){int i=audio_port(A0);if(i<0)return E32(0x80260003);__atomic_store_n(&heard[i].used,0,5);sound[i].used=0;return 0;}
F(audio_volume){int i=audio_port(A0);if(i<0)return E32(0x80260003);if(!A2)return E32(0x80260004);
    for(uint32_t v=0;v<sound[i].channels;++v)if((uint32_t)A1>>v&1){uint32_t x=D(A2+4*v);if(x>32768)return E32(0x8026000b);sound[i].volume[v]=x;}return 0;}
F(audio_output){int i=audio_port(A0);if(i<0)return E32(0x80260003);if(!A1)return 0;uint64_t t=now(),period=sound[i].frames*UINT64_C(1000000000)/48000;
    if(!sound[i].due||t>sound[i].due+8*period)sound[i].due=t;else if(sound[i].due>t)nap(sound[i].due-t);sound[i].due+=period;
    hear(i,A1);if(heard[i].playing){uint32_t q=heard[i].written-heard[i].read;if(q>4800)sound[i].due+=period/32;else if(q<1800)sound[i].due-=period/32;}   /* the speakers' clock leads */
    return sound[i].frames*sound[i].channels;}
F(audio_state){int i=audio_port(A0);if(i<0)return E32(0x80260003);if(!A1)return E32(0x80260004);__builtin_memset(P(A1),0,32);ST16(A1,1);ST8(A1+2,sound[i].channels>2?2:sound[i].channels);return 0;}
/* video output: one 1920x1080 screen at 59.94 Hz */
#define REFRESH UINT64_C(16683350)
static struct { uint64_t labels[16],buffers[16],flips,flip_arg,flip_time,submitted; int current; uint32_t pitch,width,height,format; } video={.current=-1,.flip_arg=~UINT64_C(0)};
int video_labels(uint64_t *a){*a=(uint64_t)video.labels;return 16;}
static uint64_t vblanks(void){return (now()-started_at)/REFRESH;}
F(video_open){return (uint32_t)A1||(uint32_t)A2?E32(0x80290001):1;}
F(video_resolution){if((uint32_t)A0!=1)return E32(0x8029000b);uint64_t o=A1;__builtin_memset(P(o),0,48);D(o)=D(o+8)=1920;D(o+4)=D(o+12)=1080;Q(o+16)=3;*(float*)P(o+24)=50;return 0;}
F(video_capability){if((uint32_t)A0!=1)return E32(0x8029000b);Q(A1)=0;return 0;}
F(video_attribute){uint64_t o=A0;__builtin_memset(P(o),0,40);D(o)=A1;D(o+4)=A2;D(o+8)=A3;D(o+12)=A4;D(o+16)=A5;D(o+20)=D(c->gpr[4]+8);return 0;}
F(video_register){uint32_t first=A1,n=A3;if(!A2||!A4)return E32(0x80290002);if((uint32_t)A0!=1)return E32(0x8029000b);if(first+n>16)return E32(0x80290001);
    for(uint32_t i=0;i<n;++i)video.buffers[first+i]=Q(A2+8*i);video.format=D(A4);video.width=D(A4+12);video.height=D(A4+16);video.pitch=D(A4+20);
    LOG("screen: %d buffers of %dx%d, format %x",n,video.width,video.height,video.format);return 0;}
static uint32_t flips_waiting(void);
F(video_flip_status){if(!A1)return E32(0x80290002);uint64_t o=A1;__builtin_memset(P(o),0,64);Q(o)=video.flips;Q(o+8)=video.flip_time/1000;Q(o+16)=video.flip_time;
    Q(o+24)=video.flip_arg;Q(o+32)=video.submitted;D(o+52)=(uint32_t)(flips_waiting());D(o+56)=video.current;return 0;}
F(video_wait){(void)c;uint64_t next=started_at+(vblanks()+1)*REFRESH,t=now();if(next>t)nap(next-t);return 0;}
F(video_gamma){float g=*(float*)c->ymm[0];if(!(g>=.1f&&g<=2))return E32(0x80290001);*(float*)P(A0)=g;return 0;}
F(video_mode_any){__builtin_memset(P(A0),255,(uint32_t)A1);D(A0)=A1;return 0;}
F(video_configure){uint8_t color=LD8(A2+6);return (uint32_t)A1||(color!=255&&color!=12)?E32(0x80290001):0;}
F(video_event){return A0?0:E32(0x8029000c);}
F(equeue_create){if(!A0)return ERR(22);Q(A0)=(uint64_t)halloc(64);return 0;}
/* the console's own dialogs: none is drawn yet, so one that opens is closed at once (as the native port's) */
static struct { int ready,status; } dialogs[10];
static uint64_t dialog_init(int i){if(dialogs[i].ready)return E32(0x80b80004);dialogs[i].ready=1;dialogs[i].status=1;return 0;}
static uint64_t dialog_open(int i){if(!dialogs[i].ready)return E32(0x80b80003);LOG("dialog %d opened: closed at once",i);dialogs[i].status=3;return 0;}
static uint64_t dialog_end(int i){if(!dialogs[i].ready)return E32(0x80b80003);dialogs[i].ready=dialogs[i].status=0;return 0;}
#define DIALOG(n,i) F(n##_dialog_init){(void)c;return dialog_init(i);} F(n##_dialog_open){(void)c;return dialog_open(i);} F(n##_dialog_status){(void)c;return dialogs[i].status;} F(n##_dialog_end){(void)c;return dialog_end(i);}
DIALOG(msg,1) DIALOG(save,2) DIALOG(profile,3) DIALOG(commerce,4) DIALOG(browser,6) DIALOG(invite,7) DIALOG(signin,8) DIALOG(custom,9)
F(msg_dialog_result){if(!dialogs[1].ready)return E32(0x80b80003);if(!A0)return E32(0x80b80001);D(A0+4)=0;D(A0+8)=1;__builtin_memset(P(A0+12),0,32);return 0;}
/* text entry: the page shows a field of its own (page/game.mjs) and answers here. state: 0 none, 1 asked, 2 answered */
static struct { uint32_t state,cancelled,max; uint16_t title[128],text[256]; } asked; static uint64_t asked_at;
EXPORT(ime) uint64_t ime(void){return (uint64_t)&asked;}
static void copy16(uint64_t to,uint64_t from,uint32_t max){uint32_t n=0;if(from)for(;n<max&&LD16(from+2*n);++n)ST16(to+2*n,LD16(from+2*n));ST16(to+2*n,0);}
F(ime_open){uint64_t p=A0,to=p?Q(p+40):0;uint32_t max=p?LD32(p+36):0;if(!to||!max)return E32(0x80bc0004);if(__atomic_load_n(&asked.state,5)==1)return E32(0x80bc0003);
    asked_at=to;asked.max=max<255?max:255;asked.cancelled=0;copy16((uint64_t)asked.title,Q(p+72),127);copy16((uint64_t)asked.text,to,asked.max);
    __atomic_store_n(&asked.state,1,5);return 0;}
F(ime_status){(void)c;uint32_t s=__atomic_load_n(&asked.state,5);if(s==2&&asked_at){if(!asked.cancelled)copy16(asked_at,(uint64_t)asked.text,asked.max);asked_at=0;}return s;}
F(ime_result){if(ime_status(c)!=2)return E32(0x80bc0101);if(A0)D(A0)=asked.cancelled;return 0;}
F(ime_end){(void)c;__atomic_store_n(&asked.state,0,5);asked_at=0;return 0;}
/* ---- trophies: which ones are unlocked, kept as 128 bits in a file of the user ---- */
#include "../../src/ctr_trophies.h"
static struct { uint32_t flags[4]; int loaded; Lock l; } trophies;
static int trophy_file(int write){int fd=host_open("/trophies.bin",write?0x601:0,0x1b6);if(fd<0)return 0;
    if(write)host_write(fd,(uint64_t)trophies.flags,16,0);else host_read(fd,(uint64_t)trophies.flags,16,0);host_close(fd);return 1;}
static void trophy_load(void){if(!trophies.loaded){trophies.loaded=1;trophy_file(0);}}
F(trophy_context){if(!A0)return 0x80551604;D(A0)=1;return 0;}
F(trophy_register){lock(&trophies.l);trophy_load();unlock(&trophies.l);return 0;}
F(trophy_state){if(!A2||!A3)return 0x80551604;lock(&trophies.l);trophy_load();for(int i=0;i<4;++i)D(A2+4*i)=trophies.flags[i];unlock(&trophies.l);D(A3)=CTR_TROPHY_COUNT;return 0;}
F(trophy_unlock){uint32_t id=A2;if(A3)D(A3)=~0u;if(id>=128)return 0x80551604;
    lock(&trophies.l);trophy_load();uint64_t r=0;
    if(trophies.flags[id/32]>>(id%32)&1)r=0x8055160f;else{trophies.flags[id/32]|=1u<<(id%32);LOG("trophy %d unlocked",id);
        int missing=0;for(int i=1;i<CTR_TROPHY_COUNT;++i)missing+=!(trophies.flags[i/32]>>(i%32)&1);
        if(!missing&&!(trophies.flags[0]&1)){trophies.flags[0]|=1;if(A3)D(A3)=0;}
        trophy_file(1);}
    unlock(&trophies.l);return r;}
static void trophy_blank(uint64_t p){if(p){uint64_t n=Q(p);if(n>8&&n<4096)__builtin_memset(P(p+8),0,n-8);}}
F(trophy_game_info){trophy_blank(A2);trophy_blank(A3);return 0;} F(trophy_info){trophy_blank(A3);trophy_blank(A4);return 0;}
/* ---- POSIX scheduling: recorded only ---- */
F(posix_get_param){if(!A0)return 3;if(!A1||!A2)return 22;Attr *a=&((Thread*)P(A0))->attr;D(A1)=a->policy;D(A2)=a->prio;return 0;}
F(posix_set_param){if(!A0)return 3;if(!A2||(uint32_t)A1-1>2)return 22;Attr *a=&((Thread*)P(A0))->attr;a->policy=A1;a->prio=D(A2);return 0;}
