/* The decoder of the program's archives (LZMA), written in C instead of translated: loading a level is mostly this.
 * It is the public domain LZMA SDK 9.20's LzmaDec_DecodeReal2, with the same state after every call, so the program's
 * own code around it goes on as it is. The bits of a tree are decoded without branches, which can not be foreseen. */
typedef struct{uint32_t lc,lp,pb,dicSize;uint16_t *probs;uint8_t *dic;const uint8_t *buf;uint32_t range,code;uint64_t dicPos,dicBufSize;
    uint32_t processedPos,checkDicSize,state,reps[4],remainLen;}LzmaDec;
enum{L_REP=192,L_G0=204,L_G1=216,L_G2=228,L_0LONG=240,L_SLOT=432,L_SPEC=688,L_ALIGN=802,L_LEN=818,L_REPLEN=1332,L_LIT=1846,L_END=274};
#define L_NORM if(range<1u<<24){range<<=8;code=code<<8|*buf++;}
#define L_IF0(p) ttt=*(p);L_NORM bound=(range>>11)*ttt;if(code<bound)
#define L_0(p) range=bound;*(p)=(uint16_t)(ttt+((2048-ttt)>>5));
#define L_1(p) range-=bound;code-=bound;*(p)=(uint16_t)(ttt-(ttt>>5));
/* one bit, into `bit` */
#define L_BIT(p) {uint16_t *q=(p);ttt=*q;L_NORM bound=(range>>11)*ttt;uint32_t less=code-bound,rest=range-bound;bit=code>=bound; \
    range=bit?rest:bound;code=bit?less:code;*q=(uint16_t)(ttt+(uint32_t)((int32_t)((bit?31u:2048u)-ttt)>>5));}
#define L_TREE(p,limit,i) {uint16_t *tree=(p);i=1;do{L_BIT(tree+i)i=i+i+bit;}while(i<(limit));i-=(limit);}
static int lzma_real(LzmaDec *p,uint64_t limit,const uint8_t *last){
    uint16_t *const probs=p->probs;uint8_t *const dic=p->dic;const uint64_t size=p->dicBufSize;uint64_t at=p->dicPos;const uint8_t *buf=p->buf;
    uint32_t state=p->state,rep0=p->reps[0],rep1=p->reps[1],rep2=p->reps[2],rep3=p->reps[3],done=p->processedPos,range=p->range,code=p->code,len=0,ttt,bound,bit;
    const uint32_t check=p->checkDicSize,lc=p->lc,pbMask=(1u<<p->pb)-1,lpMask=(1u<<p->lp)-1;
    do{
        const uint32_t pos=done&pbMask;uint16_t *prob=probs+(state<<4)+pos;
        L_IF0(prob){L_0(prob)
            uint32_t s=1;prob=probs+L_LIT;
            if(check||done)prob+=0x300*(((done&lpMask)<<lc)+(dic[(at?at:size)-1]>>(8-lc)));
            if(state<7){state-=state<4?state:3;do{L_BIT(prob+s)s=s+s+bit;}while(s<0x100);}
            else{
                uint32_t match=dic[at-rep0+(at<rep0?size:0)],offs=0x100;state-=state<10?3:6;
                do{match<<=1;uint32_t b=match&offs;L_BIT(prob+offs+b+s)s=s+s+bit;offs&=bit?b:~b;}while(s<0x100);
            }
            dic[at++]=(uint8_t)s;++done;continue;
        }
        L_1(prob)prob=probs+L_REP+state;
        L_IF0(prob){L_0(prob)state+=12;prob=probs+L_LEN;}
        else{L_1(prob)
            if(!check&&!done)return 1;
            prob=probs+L_G0+state;
            L_IF0(prob){L_0(prob)prob=probs+L_0LONG+(state<<4)+pos;
                L_IF0(prob){L_0(prob)dic[at]=dic[at-rep0+(at<rep0?size:0)];++at;++done;state=state<7?9:11;continue;}
                L_1(prob)
            }else{uint32_t d;L_1(prob)prob=probs+L_G1+state;
                L_IF0(prob){L_0(prob)d=rep1;}
                else{L_1(prob)prob=probs+L_G2+state;L_IF0(prob){L_0(prob)d=rep2;}else{L_1(prob)d=rep3;rep3=rep2;}rep2=rep1;}
                rep1=rep0;rep0=d;
            }
            state=state<7?8:11;prob=probs+L_REPLEN;
        }
        {uint32_t first,n;uint16_t *q;
            L_IF0(prob){L_0(prob)q=prob+2+(pos<<3);first=0;n=8;}
            else{L_1(prob)L_IF0(prob+1){L_0(prob+1)q=prob+130+(pos<<3);first=8;n=8;}else{L_1(prob+1)q=prob+258;first=16;n=256;}}
            L_TREE(q,n,len)len+=first;}
        if(state>=12){
            uint32_t distance;L_TREE(probs+L_SLOT+((len<4?len:3)<<6),64,distance)
            if(distance>=4){
                const uint32_t slot=distance;uint32_t n=(slot>>1)-1,i=1;distance=2|(slot&1);
                if(slot<14){uint32_t mask=1;distance<<=n;prob=probs+L_SPEC+distance-slot-1;do{L_BIT(prob+i)i=i+i+bit;distance|=bit?mask:0;mask<<=1;}while(--n);}
                else{
                    n-=4;do{L_NORM range>>=1;code-=range;const uint32_t t=0-(code>>31);distance=(distance<<1)+(t+1);code+=range&t;}while(--n);
                    prob=probs+L_ALIGN;distance<<=4;for(uint32_t k=0;k<4;++k){L_BIT(prob+i)i=i+i+bit;distance|=bit<<k;}
                    if(distance==0xffffffff){len+=L_END;state-=12;break;}
                }
            }
            rep3=rep2;rep2=rep1;rep1=rep0;rep0=distance+1;
            if(distance>=(check?check:done))return 1;
            state=state<19?7:10;
        }
        len+=2;
        if(limit==at)return 1;
        {const uint64_t rest=limit-at;const uint32_t n=rest<len?(uint32_t)rest:len;uint64_t from=at-rep0+(at<rep0?size:0);done+=n;len-=n;
            if(from+n<=size){
                uint8_t *to=dic+at;const uint8_t *s=dic+from,*const end=to+n;at+=n;
                if(from<at-n&&rep0>=16)for(;end-to>=16;to+=16,s+=16)wasm_v128_store(to,wasm_v128_load(s));
                while(to<end)*to++=*s++;
            }else for(uint32_t k=0;k<n;++k){dic[at++]=dic[from];if(++from==size)from=0;}}
    }while(at<limit&&buf<last);
    L_NORM
    p->buf=buf;p->range=range;p->code=code;p->remainLen=len;p->dicPos=at;p->processedPos=done;
    p->reps[0]=rep0;p->reps[1]=rep1;p->reps[2]=rep2;p->reps[3]=rep3;p->state=state;return 0;
}
/* what is left of a match that reached the end of the last piece; the program does it by itself before it asks for more */
static void lzma_rest(LzmaDec *p,uint64_t limit){
    if(!p->remainLen||p->remainLen>=L_END)return;
    uint64_t at=p->dicPos;uint32_t n=p->remainLen;const uint32_t rep0=p->reps[0];if(limit-at<n)n=(uint32_t)(limit-at);
    if(!p->checkDicSize&&p->dicSize-p->processedPos<=n)p->checkDicSize=p->dicSize;
    p->processedPos+=n;p->remainLen-=n;
    for(;n;--n,++at)p->dic[at]=p->dic[at-rep0+(at<rep0?p->dicBufSize:0)];
    p->dicPos=at;
}
static int lzma_decode(LzmaDec *p,uint64_t limit,const uint8_t *last){
    do{
        uint64_t to=limit;
        if(!p->checkDicSize){const uint32_t rest=p->dicSize-p->processedPos;if(limit-p->dicPos>rest)to=p->dicPos+rest;}
        if(lzma_real(p,to,last))return 1;
        if(p->processedPos>=p->dicSize)p->checkDicSize=p->dicSize;
        lzma_rest(p,limit);
    }while(p->dicPos<limit&&p->buf<last&&p->remainLen<L_END);
    if(p->remainLen>L_END)p->remainLen=L_END;
    return 0;
}
void hook_lzma(Ctx *c){c->gpr[0]=(uint64_t)lzma_decode((LzmaDec*)c->gpr[7],c->gpr[6],(const uint8_t*)c->gpr[2]);c->gpr[4]+=8;}
