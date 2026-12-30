/* The adventure for two: a second player with a copy of the character in its trophy races, CTR challenges, races with a boss and cups, in split screen, in the place of
   one of the computer's karts. The better placed of the two counts, and all that is won is the first player's. The functions and places
   are those of the European 1.21 (translate.py, BEFORE, says where they are called from and checks them); in another copy there is none of this. */
#include "x64rt.h"
#include "boot_table.h"
#define EXPORT(n) __attribute__((export_name(#n)))
/* for the page: 0 wanted, a second player is there (the page writes it); 1 what runs, 0 not the adventure, 1 the adventure with one
   player, 2 with two */
volatile uint32_t coop[2];
EXPORT(coop_at) uint64_t coop_at(void){return (uint64_t)coop;}
#ifdef COOP
__attribute__((import_module("env"),import_name("log"))) void host_log(const char*,uint64_t,uint64_t,uint64_t,uint64_t);
void F_94efa0(Ctx*);void F_9c52c0(Ctx*);void F_bd5de0(Ctx*);void F_c1d800(Ctx*);void F_c2e400(Ctx*);void F_f351a0(Ctx*);
enum{ADVENTURE=1,TROPHY=1,BOSS=4,CTR=5,CUP=6,PAINT=1,GREEN=40,RED=20};
/* calls one of the game's functions with the caller's registers kept, below `room` bytes of its stack */
static uint64_t game(Ctx *c,void(*f)(Ctx*),uint64_t a,uint64_t b,uint64_t d,uint64_t room){
    Ctx kept=*c;c->gpr[4]=((c->gpr[4]-256-room)&~UINT64_C(15))-8;ST64(c->gpr[4],0);c->gpr[7]=a;c->gpr[6]=b;c->gpr[2]=d;f(c);uint64_t r=c->gpr[0];*c=kept;return r;}
/* one more holder of a name of the engine */
static uint64_t held(uint64_t name){if(name)__atomic_fetch_add((uint32_t*)P(name-8),1,5);return name;}
static uint64_t judge; /* what the game keeps the end of a race with, known from the first racer who arrives */
static uint32_t ended; /* this race has been ended here */
/* before a level is loaded: how many play in it */
void coop_load(Ctx *c){
    judge=0;ended=0;
    uint64_t client=game(c,F_94efa0,0,0,0,0),race=LD64(IMAGE+0x2acde48),players=LD64(IMAGE+0x2ad4e30),who=LD64(IMAGE+0x2ad0730),karts=LD64(IMAGE+0x2ac57c0);
    if(!client||!race||!players||!who||!karts)return;
    if(LD32(client+0x148)!=ADVENTURE){coop[1]=0;return;}
    uint32_t mode=LD32(race+0xd40),two=coop[0]&&(mode==TROPHY||mode==BOSS||mode==CTR||mode==CUP)&&LD64(who+0x58)&&LD64(karts+0x10)&&LD64(karts+0x18);
    if(!two&&coop[1]!=2){coop[1]=1;return;}                            /* as the game does by itself */
    uint64_t kart=LD64(karts+0x18);
    if(two){
        uint64_t name=((c->gpr[4]-128)&~UINT64_C(15)),first=LD64(karts+0x10);
        ST64(name,held(LD64(who+0x58)));game(c,F_c1d800,who,1,name,256);
        /* the kart to have at the start: one that comes later finds nobody to drive it */
        if(LD64(first+0x38)&&LD64(kart+0x38)!=LD64(first+0x38)){ST64(kart+0x38,held(LD64(first+0x38)));}
        ST32(kart+0x40,LD32(first+0x40));
    }else if(kart)ST64(kart+0x38,0);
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
void coop_arrival(Ctx *c){judge=c->gpr[7];}
/* before each step of the karts: a race that has nothing left to say ends. When the second player has left and the first has arrived,
   the second arrives too, or the race would wait for them; against a boss it is over as soon as anyone arrives, as it is for one player */
void coop_karts(Ctx *c){
    uint64_t all=LD64(IMAGE+0x2ad4b70),list=all?LD64(all+0x10):0,race=LD64(IMAGE+0x2acde48),late=0;if(coop[1]!=2||!judge||!list||!race)return;
    uint32_t boss=LD32(race+0xd4c)==BOSS,over=0,any=0;if(coop[0]&&!boss)return;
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
/* at the end of a trophy race, a CTR challenge or a race with a boss the game asks how the last player to arrive did; at a cup's, how each did. The letters
   of a challenge are the race's, whoever takes them */
void coop_award(Ctx *c){
    uint64_t all=LD64(IMAGE+0x2ad4b70),list=all?LD64(all+0x10):0,best=c->gpr[6];uint32_t mode=LD32(c->gpr[7]+0xd4c);if(coop[1]!=2||!list||!best||(mode!=TROPHY&&mode!=BOSS&&mode!=CTR))return;
    for(uint32_t k=0;k<LD32(list+0xc);++k){uint64_t r=LD64(LD64(list+0x20)+8*k);if(r&&LD64(r+0x10)&&LD32(r+0x58)<LD32(best+0x58))best=r;}
    host_log("adventure: the better of the two is in place %d",LD32(best+0x58),0,0,0);c->gpr[6]=best;
}
#endif
