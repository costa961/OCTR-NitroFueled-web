/* The adventure for two: a second player with a copy of the character in its trophy races, CTR challenges, relic races, crystal challenges, races with a boss and cups, in split screen, in the place of
   one of the computer's karts. The better placed of the two counts, and all that is won is the first player's. The functions and places
   are those of the European 1.21 (translate.py, BEFORE, says where they are called from and checks them); in another copy there is none of this. */
#include "x64rt.h"
#include "boot_table.h"
#define EXPORT(n) __attribute__((export_name(#n)))
/* for the page: 0 wanted, a second player is there (the page writes it); 1 what runs, 0 not the adventure, 1 the adventure with one
   player, 2 with two; of a crystal challenge or a relic race for two: 2 the time left, or the race's, in hundredths of a second and one more, or 0,
   3 the crystals taken and, above the lowest 16 bits, how many there are, or 0, 4 goes up by one with every step of the race, 5 a relic race for two is on */
volatile uint32_t coop[6];
EXPORT(coop_at) uint64_t coop_at(void){return (uint64_t)coop;}
#ifdef COOP
__attribute__((import_module("env"),import_name("log"))) void host_log(const char*,uint64_t,uint64_t,uint64_t,uint64_t);
void F_94efa0(Ctx*);void F_9c52c0(Ctx*);void F_bd5de0(Ctx*);void F_c1d800(Ctx*);void F_c2e400(Ctx*);void F_f351a0(Ctx*);void F_3dbf90(Ctx*);void F_eacfd0(Ctx*);void F_f9fb50(Ctx*);void F_c22550(Ctx*);
enum{ADVENTURE=1,TROPHY=1,RELIC=3,BOSS=4,CTR=5,CUP=6,CRYSTALS=8,PAINT=1,GREEN=40,RED=20};
/* calls one of the game's functions with the caller's registers kept, below `room` bytes of its stack */
static uint64_t game(Ctx *c,void(*f)(Ctx*),uint64_t a,uint64_t b,uint64_t d,uint64_t room){
    Ctx kept=*c;c->gpr[4]=((c->gpr[4]-256-room)&~UINT64_C(15))-8;ST64(c->gpr[4],0);c->gpr[7]=a;c->gpr[6]=b;c->gpr[2]=d;f(c);uint64_t r=c->gpr[0];*c=kept;return r;}
/* one more holder of a name of the engine */
static uint64_t held(uint64_t name){if(name)__atomic_fetch_add((uint32_t*)P(name-8),1,5);return name;}
static uint64_t judge; /* what the game keeps the end of a race with, known from the first racer who arrives */
static uint32_t ended; /* this race has been ended here */
static uint32_t most;  /* the time a crystal challenge starts with */
/* one of the race's own components, by its kind */
static uint64_t part(Ctx *c,uint64_t kind){
    uint32_t e=LD32(IMAGE+0x2a92888),i=e&0x7fff;uint64_t t=LD64(IMAGE+0x2a92880),n=t?LD64(t+0x28):0;
    if(!(LD32(IMAGE+0x2a92868)&255)||e==LD32(IMAGE+0x2a922d0)||!(e&0x8000)||!n||LD32(n+0xc)<=i||(LD32(LD64(n+0x20)+2*i)&0xffff)!=(e&0xffff))return 0;
    uint64_t race=LD64(LD64(t+0x20)+8*i);return race?game(c,F_3dbf90,race,LD64(kind),0,0):0;}
/* the race's clock stands still, once it is over: for two the game would let it go on behind the results. It counts in 1/8192 of a second */
static void stop(Ctx *c){
    uint64_t clock=part(c,IMAGE+0x2ad3ec8),t=clock?LD64(clock+0x28):0;if(!t||!LD8(t+0x14)||LD8(t+0x15))return;
    int32_t now=(int32_t)game(c,F_eacfd0,0,0,0,0);if(now>=0){ST32(t+0x10,(uint32_t)now+LD32(t+0xc));ST8(t+0x15,1);}}
/* the game shows two players how many crystals they have, but not the time they have left: for the page (clock.mjs) */
static void challenge(Ctx *c,uint32_t over){
    uint64_t clock=over?0:part(c,IMAGE+0x2ad3ec8),crystals=clock?part(c,IMAGE+0x2ab5e90):0;uint32_t left=0;
    if(crystals){float s;uint32_t bits=LD32(clock+0x3c);__builtin_memcpy(&s,&bits,4);if(s>0&&s<3600)left=(uint32_t)(s*100);if(left>most)most=left;
        coop[3]=(LD32(crystals+0x2c)&0xffff)|LD32(crystals+0x28)<<16;}
    coop[2]=left&&left<most?left+1:0;++coop[4];}                      /* until it runs there is the flight over the arena */
/* nor the time of a relic race, which is one for both, as are the crates that stop it */
static void relic(Ctx *c,uint32_t over){
    int32_t t=over?0:(int32_t)game(c,F_eacfd0,0,0,0,0);coop[3]=0;coop[2]=t>0?(uint32_t)((uint64_t)t*100/8192)+1:0;coop[5]=!over;++coop[4];}
/* before a level is loaded: how many play in it. Not two in what follows the last boss, the credits and the scrapbook (octane/octane_...), though
   the game still calls it a race. From one race of a cup to the next they stay as many, whoever has come or gone: the points are the racers' */
void coop_load(Ctx *c){
    judge=0;ended=0;most=0;coop[2]=coop[5]=0;
    uint64_t client=game(c,F_94efa0,0,0,0,0),race=LD64(IMAGE+0x2acde48),players=LD64(IMAGE+0x2ad4e30),who=LD64(IMAGE+0x2ad0730),karts=LD64(IMAGE+0x2ac57c0);
    if(!client||!race||!players||!who||!karts)return;
    if(LD32(client+0x148)!=ADVENTURE){coop[1]=0;return;}
    uint64_t after;__builtin_memcpy(&after,"/octane_",8);
    uint32_t mode=LD32(race+0xd40),cup=mode==CUP&&LD32(race+0xd4c)==CUP;
    uint32_t two=(cup?coop[1]==2:coop[0])&&LD64(c->gpr[7]+6)!=after&&(mode==TROPHY||mode==RELIC||mode==BOSS||mode==CTR||mode==CUP||mode==CRYSTALS)&&LD64(who+0x58)&&LD64(karts+0x10)&&LD64(karts+0x18);
    if(!two&&coop[1]!=2){coop[1]=1;return;}                            /* as the game does by itself */
    uint64_t kart=LD64(karts+0x18);
    if(two){
        uint64_t name=((c->gpr[4]-128)&~UINT64_C(15)),first=LD64(karts+0x10);
        ST64(name,held(LD64(who+0x58)));game(c,F_c1d800,who,1,name,256);
        /* the kart to have at the start: one that comes later finds nobody to drive it */
        if(LD64(first+0x38)&&LD64(kart+0x38)!=LD64(first+0x38)){ST64(kart+0x38,held(LD64(first+0x38)));}
        ST32(kart+0x40,LD32(first+0x40));
    }else{
        /* on the way back to the hub the game has taken the second player away by now; to the credits it does not, and the hub after them would
           keep the screen split. So as it does there: the racers first, then who drives them */
        uint64_t racers=LD64(IMAGE+0x2ad4b70),drivers=LD64(IMAGE+0x2ad1160),list=drivers?LD64(drivers+0x10):0;
        if(racers&&list&&(int32_t)LD32(list+0xc)>1){game(c,F_f9fb50,racers,0,0,0);game(c,F_c22550,drivers,0,0,0);}
        if(kart)ST64(kart+0x38,0);
    }
    if(LD32(players+0x24)!=1+two){
        ST32(players+0x20,1+two);game(c,F_c2e400,players,0,0,0);
        if(two){game(c,F_9c52c0,0,0,0,0);game(c,F_bd5de0,who,0,0,0);}     /* here before the computer's racers are chosen, which take the places left */
    }
    /* dressed as the first, but green, so that the two can be told apart; red if the first is green */
    uint64_t looks=LD64(IMAGE+0x2ac4ec8);
    if(looks)for(int k=0;k<4;++k){
        uint32_t own=LD32(looks+0x10+0x20*k);
        ST32(looks+0x98+0x20*k,!two?(k==2?~0u:0):k!=PAINT?own:own==GREEN?RED:GREEN);}
    coop[1]=1+two;host_log("adventure: %d players in %s",1+two,c->gpr[7],0,0);
}
/* a racer arrives. The game ends a relic race for both with the first, but the other would keep the time of their last lap */
void coop_arrival(Ctx *c){
    judge=c->gpr[7];uint64_t all=LD64(IMAGE+0x2ad4b70),list=all?LD64(all+0x10):0,race=LD64(IMAGE+0x2acde48),who=c->gpr[6];
    if(coop[1]!=2||!list||!race||!who||LD32(race+0xd4c)!=RELIC)return;
    for(uint32_t k=0;k<LD32(list+0xc);++k){uint64_t r=LD64(LD64(list+0x20)+8*k);if(r&&r!=who&&LD8(r+0x8c))return;}
    uint32_t time=LD32(who+0x98);for(uint32_t k=0;k<LD32(list+0xc);++k){uint64_t r=LD64(LD64(list+0x20)+8*k);if(r)ST32(r+0x98,time);}
    stop(c);
    host_log("adventure: the relic race is over, %d hundredths",(uint64_t)time*100/8192,0,0,0);
}
/* before each step of the karts: a race that has nothing left to say ends. When the second player has left and the first has arrived,
   the second arrives too, or the race would wait for them; against a boss it is over as soon as anyone arrives, as it is for one player */
void coop_karts(Ctx *c){
    uint64_t all=LD64(IMAGE+0x2ad4b70),list=all?LD64(all+0x10):0,race=LD64(IMAGE+0x2acde48),late=0;if(coop[1]!=2||!list||!race)return;
    uint32_t mode=LD32(race+0xd4c);
    if(mode==CRYSTALS||mode==RELIC){uint32_t over=0;for(uint32_t k=0;k<LD32(list+0xc);++k){uint64_t r=LD64(LD64(list+0x20)+8*k);if(r)over|=LD8(r+0x8c);}if(over)stop(c);if(mode==RELIC)relic(c,over);else challenge(c,over);}
    if(!judge)return;
    uint32_t boss=mode==BOSS,over=0,any=0;if(coop[0]&&!boss)return;
    for(uint32_t k=0;k<LD32(list+0xc);++k){
        uint64_t r=LD64(LD64(list+0x20)+8*k),h=r?LD64(r+0x10):0;if(!r)continue;
        uint32_t human=h&&!(LD32(h)&0x30000000)&&LD64(h+0x28),second=human&&LD32(LD64(h+0x28)+0xb0)==1,arrived=LD8(r+0x8c);any|=arrived;
        if(arrived)over|=boss||(human&&!second);
        else if(boss?human&&(!late||LD32(r+0x58)<LD32(late+0x58)):second)late=r;
    }
    if(!any)ended=0; /* the same race again, which does not load anything */
    if(!late||!over||ended)return;
    host_log(boss?"adventure: the race with the boss is decided":"adventure: the second player has left, the race is over",0,0,0,0);
    ended=1;game(c,F_f351a0,judge,late,0,0);
}
/* at the end of a trophy race, a CTR challenge, a relic race or a race with a boss the game asks how the last player to arrive did; at a cup's, how each did. The letters
   of a challenge are the race's, whoever takes them */
void coop_award(Ctx *c){
    uint64_t all=LD64(IMAGE+0x2ad4b70),list=all?LD64(all+0x10):0,best=c->gpr[6];uint32_t mode=LD32(c->gpr[7]+0xd4c);if(coop[1]!=2||!list||!best||(mode!=TROPHY&&mode!=RELIC&&mode!=BOSS&&mode!=CTR))return;
    for(uint32_t k=0;k<LD32(list+0xc);++k){uint64_t r=LD64(LD64(list+0x20)+8*k);if(r&&LD64(r+0x10)&&LD32(r+0x58)<LD32(best+0x58))best=r;}
    host_log("adventure: the better of the two is in place %d",LD32(best+0x58),0,0,0);c->gpr[6]=best;
}
#endif
