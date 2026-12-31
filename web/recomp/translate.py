"""Translates a plaintext x86-64 ELF/SELF to C for WebAssembly.

Each function becomes `void F_address(Ctx*)`: registers are C locals, spilled to the context around calls; flags are
computed eagerly (clang drops the unused ones); jumps are gotos. Return addresses are pushed on the guest stack as
the CPU does. What it writes is made from the program it reads: keep it in out/, never commit it.
"""
import bisect, collections, concurrent.futures, pathlib, re, struct, sys

import capstone
from capstone import x86

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'tools'))
import feasibility
import options

IMAGE = 0x20000000  # where the harness maps the program, natively and in WebAssembly
R64 = 'rax rcx rdx rbx rsp rbp rsi rdi r8 r9 r10 r11 r12 r13 r14 r15'.split()
GPR = {}
for i, r in enumerate(R64):
    if i < 8:
        s = r[1:]
        GPR.update({r: (r, 8, 0), 'e' + s: (r, 4, 0), s: (r, 2, 0), (s[0] if s[1] == 'x' else s) + 'l': (r, 1, 0)})
        if s[1] == 'x':
            GPR[s[0] + 'h'] = (r, 1, 8)
    else:
        GPR.update({r: (r, 8, 0), r + 'd': (r, 4, 0), r + 'w': (r, 2, 0), r + 'b': (r, 1, 0)})
CC = {'o': 'of', 'b': 'cf', 'e': 'zf', 'be': '(cf|zf)', 's': 'sf', 'p': 'pf', 'l': '(sf!=of)', 'le': '(zf|(sf!=of))'}
CC.update({'no': '!of', 'ae': '!cf', 'ne': '!zf', 'a': '!(cf|zf)', 'ns': '!sf', 'np': '!pf', 'ge': '(sf==of)',
           'g': '(!zf&(sf==of))'})
CMP = ['eq', 'lt', 'le', 'unord', 'neq', 'nlt', 'nle', 'ord', 'eq_uq', 'nge', 'ngt', 'false', 'neq_oq', 'ge', 'gt', 'true']

# name -> C helper of x64rt.h, applied to each 128-bit half
BIN = set('''addps subps mulps divps minps maxps addpd subpd mulpd divpd minpd maxpd addss subss mulss divss minss maxss
addsd subsd mulsd divsd minsd maxsd andps andnps orps xorps andpd andnpd orpd xorpd pand pandn por pxor paddb paddw paddd
paddq psubb psubw psubd psubq pmullw pmulld pmulhw pmulhuw pmuludq pmaddwd pminsd pmaxsd pminud pmaxud pminsw pmaxsw
pminub pmaxub pcmpeqb pcmpeqw pcmpeqd pcmpeqq pcmpgtb pcmpgtw pcmpgtd packuswb packsswb packssdw packusdw punpcklbw
punpckhbw punpcklwd punpckhwd punpckldq punpckhdq punpcklqdq punpckhqdq unpcklps unpckhps unpcklpd unpckhpd pshufb
haddps hsubps addsubps addsubpd haddpd paddsw paddsb psubsw psubsb pmaxuw pminuw pmaxsb pminsb phaddd phaddw
pmaddubsw psadbw psignd pcmpgtq pmuldq packsswb paddusb paddusw psubusb psubusw pavgb pavgw'''.split())
UN = set('''sqrtps sqrtpd rcpps rsqrtps cvtdq2ps cvtps2dq cvttps2dq movshdup movsldup movddup pabsd pabsw pabsb pmovzxbw
pmovzxbd pmovzxwd pmovzxdq pmovzxbq pmovzxwq pmovsxbq pmovsxwq pmovsxbw pmovsxbd pmovsxwd pmovsxdq'''.split())
SCALAR_UN = {'sqrtss': 4, 'sqrtsd': 8, 'rcpss': 4, 'rsqrtss': 4, 'cvtss2sd': 4, 'cvtsd2ss': 8}
IMM2 = {'dppd': 0, 'shufps': 0, 'palignr': 0, 'pblendw': 0, 'insertps': 0, 'dpps': 0, 'roundss': 0, 'roundsd': 0}
IMM1 = {'pshufd', 'pshuflw', 'pshufhw', 'roundps', 'roundpd'}
SHIFT = {'pslld', 'psrld', 'psrad', 'psllw', 'psrlw', 'psraw', 'psllq', 'psrlq'}
APPROX = {'vrcpps', 'vrcpss', 'vrsqrtps', 'vrsqrtss'}
VARIES = {'rdtsc', 'rdtscp', 'cpuid', 'xgetbv'}  # results that change from one run or CPU to the next


# compilers never write these for a program: code that has them is data, or was entered in the middle of an instruction
NEVER = set('''in out insb insd outsb outsd cli sti std popfq pushfq popf pushf enter loop loope loopne iretd iretq retf
retfq xlatb salc icebp int1 into bound arpl les lds cwd jrcxz jecxz sysexit sysret wrmsr rdmsr'''.split())


class Unsupported(Exception):
    pass


class Function:
    """insns: the reachable instructions, by address. known: addresses that have a translation of their own."""

    after = {}  # address of an instruction -> C that runs after it (options.py)

    def __init__(self, start, insns, tables=(), known=frozenset()):
        self.start, self.insns, self.tables, self.known = start, insns, list(tables), known
        self.own = {i.address for i in insns}
        self.targets = {i.operands[0].imm for i in insns if i.group(capstone.CS_GRP_JUMP)
                        and i.operands[0].type == x86.X86_OP_IMM} | set(self.tables)
        names = {i.mnemonic for i in insns}
        self.approx = bool(names & APPROX)
        # thread-local data is the harness's own on the CPU, and there is none in WebAssembly
        self.varies = bool(names & VARIES) or any(o.type == x86.X86_OP_MEM and o.mem.segment for i in insns
                                                  if i.mnemonic != 'nop' for o in i.operands)
        self.indirect = any((i.group(capstone.CS_GRP_CALL) or i.group(capstone.CS_GRP_JUMP))
                            and i.operands[0].type != x86.X86_OP_IMM for i in insns)
        self.size = sum(i.size for i in insns)
        self.callees = set()

    def go(self, target):
        """The C that continues at another function and then returns from this one."""
        if target in self.known:
            self.callees.add(target)
            return f'{{SAVE F_{target:x}(c);return;}}'
        return f'{{SAVE icall(c,UINT64_C({IMAGE + target:#x}));return;}}'

    def call(self, i):
        op, after = i.operands[0], f'UINT64_C({IMAGE + i.address + i.size:#x})'
        if op.type == x86.X86_OP_IMM:
            if op.imm in self.known:
                self.callees.add(op.imm)
                return f'rsp-=8;ST64(rsp,{after});SAVE F_{op.imm:x}(c);LOAD'
            target = f'UINT64_C({IMAGE + op.imm:#x})'
        else:
            target = self.get(i, 0)
        return f'{{uint64_t t_={target};rsp-=8;ST64(rsp,{after});SAVE icall(c,t_);LOAD}}'

    def ea(self, op, i):
        m, parts = op.mem, []
        if m.segment:
            if m.segment not in (x86.X86_REG_FS, x86.X86_REG_GS):  # scripts/link_modules.py turns FS into GS
                raise Unsupported('segment')
            parts.append('c->fs')
        if m.base == x86.X86_REG_RIP:
            return f'UINT64_C({IMAGE + i.address + i.size + m.disp:#x})'
        if m.base:
            parts.append(self.r64(i.reg_name(m.base)))
        if m.index:
            parts.append(f'{self.r64(i.reg_name(m.index))}*{m.scale}')
        if m.disp or not (m.base or m.index):
            parts.append(f'(uint64_t)INT64_C({m.disp})')
        text = '+'.join(parts)
        return f'(uint32_t)({text})' if i.addr_size == 4 else f'({text})'

    def r64(self, name):
        reg, size, _ = GPR[name]
        return reg if size == 8 else f'(uint32_t){reg}'

    # integers
    def get(self, i, k):
        op = i.operands[k]
        n = op.size
        if op.type == x86.X86_OP_IMM:
            n = i.operands[0].size
            return f'((U{n * 8})INT64_C({op.imm}))' if op.imm != -2 ** 63 else f'((U{n * 8})INT64_MIN)'
        if op.type == x86.X86_OP_MEM:
            return f'LD{n * 8}({self.ea(op, i)})'
        reg, n, shift = GPR[i.reg_name(op.reg)]
        return f'((U{n * 8})({reg}>>{shift}))' if shift else f'((U{n * 8}){reg})'

    def put(self, i, k, value):
        op = i.operands[k]
        if op.type == x86.X86_OP_MEM:
            return f'ST{op.size * 8}({self.ea(op, i)},{value});'
        reg, n, shift = GPR[i.reg_name(op.reg)]
        if n >= 4:
            return f'{reg}=(U{n * 8})({value});'
        mask = (1 << n * 8) - 1
        return f'{reg}=({reg}&~UINT64_C({mask << shift:#x}))|((uint64_t)(U{n * 8})({value})<<{shift});'

    # vectors: h is the 128-bit half
    def vreg(self, i, k):
        m = re.fullmatch(r'([xy])mm(\d+)', i.reg_name(i.operands[k].reg))
        if not m:
            raise Unsupported(i.mnemonic + ' mm')
        return int(m[2]), m[1] == 'y'

    def isreg(self, i, k):
        return i.operands[k].type == x86.X86_OP_REG

    def v(self, i, k, h=0, size=None):
        op = i.operands[k]
        if op.type == x86.X86_OP_REG:
            return f'v{self.vreg(i, k)[0]}[{h}]'
        size = size or op.size
        if size == 32:
            size = 16
        return f'LDV{size}({self.ea(op, i)}+{16 * h})'

    def setv(self, i, lo, hi=None):
        d, _ = self.vreg(i, 0)
        return f'{{V a_={lo},b_={hi or "ZERO"};v{d}[0]=a_;v{d}[1]=b_;}}'

    def halves(self, i, f):
        """dst = f(half) for each half the destination has."""
        return self.setv(i, f(0), f(1) if self.vreg(i, 0)[1] else None)

    def stv(self, i, k):
        a, n = self.ea(i.operands[0], i), self.vreg(i, k)
        return f'{{uint64_t p_={a};STV16(p_,v{n[0]}[0]);' + (f'STV16(p_+16,v{n[0]}[1]);' if n[1] else '') + '}'

    @staticmethod
    def string(rep, what, unit):
        n = dict(b=1, w=2, d=4, q=8)[unit]
        w, T = n * 8, f'U{n * 8}'
        keep = '~UINT64_C(0)' if n == 8 else f'UINT64_C({(1 << w) - 1:#x})'
        acc = f'({T})rax'
        flags = f'{T} r_=a_-b_;cf=a_<b_;of=(({T})((a_^b_)&(a_^r_)))>>{w - 1};zf=!r_;sf=r_>>{w - 1};pf=PAR(r_);'
        step = {'movs': f'ST{w}(rdi,LD{w}(rsi));rsi+={n};rdi+={n};',
                'stos': f'ST{w}(rdi,{acc});rdi+={n};',
                'lods': f'{{{T} a_=LD{w}(rsi);rsi+={n};' + ('rax=a_;' if n >= 4 else f'rax=(rax&~{keep})|a_;') + '}',
                'cmps': f'{{{T} a_=LD{w}(rsi),b_=LD{w}(rdi);rsi+={n};rdi+={n};{flags}}}',
                'scas': f'{{{T} a_={acc},b_=LD{w}(rdi);rdi+={n};{flags}}}'}[what]
        if not rep:
            return step
        stop = '' if what in ('movs', 'stos', 'lods') else 'if(zf)break;' if rep == 'repne' else 'if(!zf)break;'
        return f'while(rcx){{{step}rcx--;{stop}}}'

    def locked(self, i, m):
        ops = i.operands
        n = ops[0].size
        if m == 'cmpxchg16b':
            return (f'{{uint64_t e_[2]={{rax,rdx}},n_[2]={{rbx,rcx}};zf=cas128({self.ea(ops[0], i)},e_,n_);'
                    'if(!zf){rax=e_[0];rdx=e_[1];}}')
        if m == 'cmpxchg8b':
            return (f'{{U64 e_=(uint32_t)rax|rdx<<32;zf=__atomic_compare_exchange_n((U64*)P({self.ea(ops[0], i)}),&e_,'
                    '(uint32_t)rbx|rcx<<32,0,5,5);if(!zf){rax=(uint32_t)e_;rdx=e_>>32;}}')
        T, top = f'U{n * 8}', n * 8 - 1
        at = f'({T}*)P({self.ea(ops[0], i)})'
        b = self.get(i, 1) if len(ops) > 1 else '1'
        res = f'zf=!r_;sf=r_>>{top};pf=PAR(r_);'
        add = f'r_=a_+b_;of=(({T})((a_^r_)&(b_^r_)))>>{top};'
        sub = f'r_=a_-b_;of=(({T})((a_^b_)&(a_^r_)))>>{top};'
        fetch = lambda how: f'{T} b_={b},a_=__atomic_fetch_{how}({at},b_,5),r_;'
        if m in ('add', 'xadd'):
            return f'{{{fetch("add")}{add}cf=r_<a_;{res}' + (self.put(i, 1, 'a_') if m == 'xadd' else '') + '}'
        if m == 'inc':
            return f'{{{fetch("add")}{add}{res}}}'
        if m == 'dec':
            return f'{{{fetch("sub")}{sub}{res}}}'
        if m == 'sub':
            return f'{{{fetch("sub")}{sub}cf=a_<b_;{res}}}'
        if m in ('and', 'or', 'xor'):
            c = {'and': '&', 'or': '|', 'xor': '^'}[m]
            return f'{{{fetch(m)}r_=a_{c}b_;cf=of=0;{res}}}'
        if m == 'xchg':
            k = 0 if ops[0].type == x86.X86_OP_MEM else 1
            return (f'{{{T} a_=__atomic_exchange_n(({T}*)P({self.ea(ops[k], i)}),{self.get(i, 1 - k)},5);'
                    f'{self.put(i, 1 - k, "a_")}}}')
        if m == 'cmpxchg':
            acc = {1: 'al', 2: 'ax'}.get(n)
            back = 'rax=e_;' if n >= 4 else f'rax=(rax&~UINT64_C({(1 << n * 8) - 1:#x}))|e_;'
            return (f'{{{T} b_=({T})rax,e_=b_;zf=__atomic_compare_exchange_n({at},&e_,{b},0,5,5);'
                    f'{{{T} t_=b_,a_=t_;b_=e_;{T} {sub}cf=a_<b_;sf=r_>>{top};pf=PAR(r_);}}if(!zf){{{back}}}}}')
        if m in ('bts', 'btr', 'btc') and ops[1].type == x86.X86_OP_IMM:
            how, v = {'bts': ('or', 'b_'), 'btr': ('and', f'({T})~b_'), 'btc': ('xor', 'b_')}[m]
            return f'{{{T} b_=({T})1<<({b}&{top});cf=(__atomic_fetch_{how}({at},{v},5)&b_)!=0;}}'
        raise Unsupported('lock ' + m)

    def one(self, i):
        m, ops = i.mnemonic, i.operands
        n = ops[0].size if ops else 8
        T, S = f'U{n * 8}', f'S{n * 8}'
        top = n * 8 - 1
        g = lambda k: self.get(i, k)
        if m.startswith('lock ') or m.startswith('cmpxchg') or m == 'xadd' or (
                m == 'xchg' and any(o.type == x86.X86_OP_MEM for o in ops)):
            return self.locked(i, m.replace('lock ', ''))
        if m in ('nop', 'vzeroupper', 'prefetcht0', 'prefetchnta', 'prefetcht1', 'prefetcht2', 'prefetchw', 'sfence'):
            if m == 'vzeroupper':
                return 'ZEROUPPER'
            return ''
        if m == 'ret':
            return f'rsp+={8 + (ops[0].imm if ops else 0)};SAVE return;'
        if i.group(capstone.CS_GRP_CALL):
            return self.call(i)
        if i.group(capstone.CS_GRP_JUMP):
            if ops[0].type != x86.X86_OP_IMM:
                cases = ''.join(f'case UINT64_C({IMAGE + t:#x}):goto L{t:x};' for t in self.tables)
                return f'{{uint64_t t_={g(0)};switch(t_){{{cases}default:SAVE icall(c,t_);return;}}}}'
            target = ops[0].imm
            goto = f'goto L{target:x};' if target in self.own else self.go(target)
            if m == 'jmp':
                return goto
            if m[1:] not in CC:
                raise Unsupported(m)
            return f'if({CC[m[1:]]}){goto}'
        if m in ('int3', 'ud2', 'int', 'hlt'):
            return f'SAVE trap(c,UINT64_C({IMAGE + i.address:#x}));return;'
        if m == 'pause':
            return 'spin_hint();'
        if m in ('mfence', 'lfence'):
            return '__atomic_thread_fence(5);'
        if m in ('rdtsc', 'rdtscp'):
            return ('{uint64_t t_=guest_tsc();rax=(uint32_t)t_;rdx=t_>>32;' + ('rcx=0;' if m == 'rdtscp' else '') + '}')
        if m == 'cpuid':
            return '{uint32_t r_[4];guest_cpuid((uint32_t)rax,(uint32_t)rcx,r_);rax=r_[0];rbx=r_[1];rcx=r_[2];rdx=r_[3];}'
        if m == 'xgetbv':
            return 'rax=7;rdx=0;'
        if m in ('ldmxcsr', 'vldmxcsr'):
            return f'c->mxcsr={g(0)};'
        if m in ('stmxcsr', 'vstmxcsr'):
            return self.put(i, 0, 'c->mxcsr')
        if m == 'lahf':
            return 'rax=(rax&~UINT64_C(0xff00))|(uint64_t)(sf<<7|zf<<6|pf<<2|2|cf)<<8;'
        if m == 'sahf':
            return '{uint8_t a_=rax>>8;sf=a_>>7;zf=a_>>6&1;pf=a_>>2&1;cf=a_&1;}'
        if m in ('cld', 'emms'):
            return ''
        text = re.fullmatch(r'(?:(rep|repe|repne) )?(movs|stos|cmps|scas|lods)([bwdq])', m)
        if text and not (ops and ops[0].type == x86.X86_OP_REG and i.reg_name(ops[0].reg).startswith('xmm')):
            return self.string(*text.groups())
        if m in ('mov', 'movabs'):
            return self.put(i, 0, g(1))
        if m == 'lea':
            return self.put(i, 0, self.ea(ops[1], i))
        if m in ('movzx',):
            return self.put(i, 0, g(1))
        if m in ('movsx', 'movsxd'):
            return self.put(i, 0, f'({T})(S{ops[1].size * 8}){g(1)}')
        if m == 'cdqe':
            return 'rax=(uint64_t)(int64_t)(int32_t)rax;'
        if m == 'cwde':
            return 'rax=(uint32_t)(int32_t)(int16_t)rax;'
        if m == 'cdq':
            return 'rdx=(uint32_t)((int32_t)rax>>31);'
        if m == 'cqo':
            return 'rdx=(uint64_t)((int64_t)rax>>63);'
        if m == 'push':
            return f'{{uint64_t t_={g(0)};rsp-=8;ST64(rsp,t_);}}'
        if m == 'pop':
            return f'{{uint64_t t_=LD64(rsp);rsp+=8;{self.put(i, 0, "t_")}}}'
        if m == 'leave':
            return 'rsp=rbp;rbp=LD64(rsp);rsp+=8;'
        if m == 'xchg':
            return f'{{{T} a_={g(0)},b_={g(1)};{self.put(i, 0, "b_")}{self.put(i, 1, "a_")}}}'
        if m[0] == 'v':
            return self.vec(i, m[1:])
        if m in ('cmc', 'stc', 'clc'):
            return {'cmc': 'cf=!cf;', 'stc': 'cf=1;', 'clc': 'cf=0;'}[m]
        if m[0] == 'f' or m == 'wait':
            return self.x87(i)
        if any(o.type == x86.X86_OP_REG and i.reg_name(o.reg).startswith('xmm') for o in ops):
            return self.legacy(i, m)
        if not ops or any(o.type == x86.X86_OP_REG and i.reg_name(o.reg) not in GPR for o in ops):
            raise Unsupported(m)
        res = f'zf=!r_;sf=r_>>{top};pf=PAR(r_);'
        ab = f'{T} a_={g(0)}' + (f',b_={g(1)}' if len(ops) > 1 else '')
        if m in ('add', 'adc'):
            c = 'cf' if m == 'adc' else '0'
            return (f'{{{ab};uint8_t c_={c};{T} r_=a_+b_+c_;cf=r_<a_||(c_&&r_==a_);of=(({T})((a_^r_)&(b_^r_)))>>{top};{res}'
                    f'{self.put(i, 0, "r_")}}}')
        if m in ('sub', 'cmp', 'sbb'):
            c = 'cf' if m == 'sbb' else '0'
            return (f'{{{ab};uint8_t c_={c};{T} r_=a_-b_-c_;cf=a_<b_||(c_&&a_==b_);of=(({T})((a_^b_)&(a_^r_)))>>{top};{res}'
                    + (self.put(i, 0, 'r_') if m != 'cmp' else '') + '}')
        if m in ('and', 'or', 'xor', 'test'):
            c = {'and': '&', 'test': '&', 'or': '|', 'xor': '^'}[m]
            if m == 'xor' and self.isreg(i, 1) and ops[0].type == x86.X86_OP_REG and ops[0].reg == ops[1].reg:
                ab = f'{T} a_=0,b_=0'
            return f'{{{ab};{T} r_=a_{c}b_;cf=of=0;{res}' + (self.put(i, 0, 'r_') if m != 'test' else '') + '}'
        if m in ('inc', 'dec'):
            s, o = ('+', f'({T})1<<{top}') if m == 'inc' else ('-', f'(({T})1<<{top})-1')
            return f'{{{ab};{T} r_=a_{s}1;of=r_==({T})({o});{res}{self.put(i, 0, "r_")}}}'
        if m == 'neg':
            return f'{{{ab};{T} r_=-a_;cf=a_!=0;of=r_==({T})(({T})1<<{top})&&a_;{res}{self.put(i, 0, "r_")}}}'
        if m == 'not':
            return self.put(i, 0, f'({T})~{g(0)}')
        if m in ('shl', 'sal', 'shr', 'sar', 'rol', 'ror'):
            count = f'({g(1)}&{63 if n == 8 else 31})' if len(ops) > 1 else '1'
            body = {'shl': f'r_=c_>{top}?0:a_<<c_;cf=c_<={top + 1}&&(a_>>({top + 1}-c_))&1;of=(r_>>{top})^cf;',
                    'shr': f'r_=c_>{top}?0:a_>>c_;cf=c_<={top + 1}&&(a_>>(c_-1))&1;of=a_>>{top};',
                    'sar': f'r_={S}_SAR(a_,c_>{top}?{top}:c_);cf=({S}_SAR(a_,c_-1>{top}?{top}:c_-1))&1;of=0;',
                    'rol': f'c_&={top};r_=c_?a_<<c_|a_>>({top + 1}-c_):a_;cf=r_&1;of=(r_>>{top})^cf;',
                    'ror': f'c_&={top};r_=c_?a_>>c_|a_<<({top + 1}-c_):a_;cf=r_>>{top};of=(r_>>{top})^((r_>>{top - 1})&1);'}
            body['sal'] = body['shl']
            flags = res if m[0] == 's' else ''
            zext = self.put(i, 0, 'a_') if n == 4 and self.isreg(i, 0) else ''
            return f'{{{T} a_={g(0)},r_;uint32_t c_={count};if(c_){{{body[m]}{flags}{self.put(i, 0, "r_")}}}else{{{zext}}}}}'
        if m in ('shld', 'shrd'):
            if n < 4:
                raise Unsupported(m + '16')
            count = f'({g(2)}&{top})'
            a, b = ('<<', '>>') if m == 'shld' else ('>>', '<<')
            return (f'{{{ab};uint32_t c_={count};if(c_){{{T} r_=a_{a}c_|b_{b}({top + 1}-c_);'
                    f'cf=(a_>>({"%d-c_" % (top + 1) if m == "shld" else "c_-1"}))&1;of=0;{res}{self.put(i, 0, "r_")}}}}}')
        if m == 'imul' and len(ops) > 1:
            a, b = (g(0), g(1)) if len(ops) == 2 else (g(1), g(2))
            return f'{{{S} a_=({S}){a},b_=({S}){b},r_;cf=of=__builtin_mul_overflow(a_,b_,&r_);{self.put(i, 0, "r_")}}}'
        if m in ('mul', 'imul', 'div', 'idiv'):
            if n < 4:
                t, w = 'U' if m in ('mul', 'div') else 'S', n * 8
                N, W = f'{t}{w}', f'{t}{w * 2}'
                low = 'rax=(rax&~UINT64_C(0xffff))|(U16)'
                if m in ('mul', 'imul'):
                    out = f'{low}r_;' + ('rdx=(rdx&~UINT64_C(0xffff))|(U16)(r_>>16);' if n == 2 else '')
                    return f'{{{W} r_=({W})(({W})({N})rax*({W})({N}){g(0)});cf=of=r_!=({W})({N})r_;{out}}}'
                if n == 1:
                    return f'{{{W} a_=({W})rax;{N} b_=({N}){g(0)};{low}((U8)(a_/b_)|(U16)(U8)(a_%b_)<<8);}}'
                return (f'{{{W} a_=({W})((U32)(U16)rdx<<16|(U16)rax);{N} b_=({N}){g(0)};{low}(a_/b_);'
                        'rdx=(rdx&~UINT64_C(0xffff))|(U16)(a_%b_);}')
            t = ('U' if m in ('mul', 'div') else 'S')
            W, N = f'{t}{n * 16}', f'{t}{n * 8}'
            w = n * 8
            if m in ('mul', 'imul'):
                over = f'({N})(r_>>{w})!=0' if t == 'U' else f'r_!=(({W})({N})r_)'
                return f'{{{W} r_=({W})({N})rax*({N}){g(0)};rax=({T})r_;rdx=({T})(r_>>{w});cf=of={over};}}'
            return (f'{{{W} a_=({W})(((U{n * 16})({T})rdx<<{w})|({T})rax);{N} b_=({N}){g(0)};'
                    f'rax=({T})(a_/b_);rdx=({T})(a_%b_);}}')
        if m.startswith('set') and m[3:] in CC:
            return self.put(i, 0, CC[m[3:]])
        if m.startswith('cmov') and m[4:] in CC:
            return self.put(i, 0, f'{CC[m[4:]]}?{g(1)}:{g(0)}')
        if m == 'bt' and (self.isreg(i, 0) or ops[1].type == x86.X86_OP_IMM):
            return f'cf=({g(0)}>>({g(1)}&{top}))&1;'
        if m in ('bts', 'btr', 'btc') and self.isreg(i, 0):
            c = {'bts': '|', 'btr': '&~', 'btc': '^'}[m]
            return f'{{{T} a_={g(0)},b_=({T})1<<({g(1)}&{top});cf=(a_&b_)!=0;{self.put(i, 0, f"a_{c}b_")}}}'
        if m == 'bextr':
            return (f'{{{T} a_={g(1)};uint32_t c_={g(2)},s_=c_&255,l_=c_>>8&255;a_=s_>{top}?0:a_>>s_;'
                    f'if(l_<={top})a_&=(({T})1<<l_)-1;zf=!a_;cf=of=0;{self.put(i, 0, "a_")}}}')
        if m == 'andn':
            return f'{{{T} r_=~{g(1)}&{g(2)};cf=of=0;{res}{self.put(i, 0, "r_")}}}'
        if m in ('blsr', 'blsi', 'blsmsk'):
            e = {'blsr': 'a_&(a_-1)', 'blsi': 'a_&-a_', 'blsmsk': 'a_^(a_-1)'}[m]
            c = 'a_!=0' if m == 'blsi' else 'a_==0'
            return f'{{{T} a_={g(1)},r_={e};cf={c};of=0;zf=!r_;sf=r_>>{top};{self.put(i, 0, "r_")}}}'
        if m in ('tzcnt', 'lzcnt', 'popcnt', 'bsf', 'bsr') and n >= 4:
            ll = 'll' if n == 8 else ''
            if m == 'popcnt':
                return f'{{{T} a_={g(1)};zf=!a_;cf=of=sf=pf=0;{self.put(i, 0, f"__builtin_popcount{ll}(a_)")}}}'
            f = f'__builtin_ctz{ll}(a_)' if m in ('tzcnt', 'bsf') else f'__builtin_clz{ll}(a_)'
            if m[0] == 'b':
                f = f if m == 'bsf' else f'{top}-{f}'
                return f'{{{T} a_={g(1)};zf=!a_;if(a_){{{self.put(i, 0, f)}}}}}'
            return f'{{{T} a_={g(1)},r_=a_?{f}:{top + 1};cf=!a_;zf=!r_;{self.put(i, 0, "r_")}}}'
        if m == 'bswap' and n >= 4:
            return self.put(i, 0, f'__builtin_bswap{n * 8}({g(0)})')
        if m == 'movbe':
            return self.put(i, 0, f'__builtin_bswap{ops[0].size * 8}({g(1)})')
        raise Unsupported(m)

    def x87(self, i):
        """By opcode: the names of the reversed subtractions and divisions differ between assemblers."""
        b = bytes(i.bytes).lstrip(b'\x9b\x26\x2e\x36\x3e\x64\x65\x66\x67\xf2\xf3' + bytes(range(0x40, 0x50)))
        if not b:
            return ''  # wait
        op, k = b[0] - 0xD8, b[1] >> 3 & 7
        if b[1] < 0xC0:
            a = self.ea(i.operands[0], i)
            if not op & 1:
                return f'x87_memory(c,{k},{a},{(1, -4, 2, -2)[op >> 1]});'
            kind = {(1, 0): 1, (1, 2): 1, (1, 3): 1, (3, 5): 3, (3, 7): 3, (7, 5): -8, (7, 7): -8, (5, 1): -8}.get(
                (op, k), {3: -4, 5: 2, 7: -2}.get(op))
            if (op, k) in ((1, 4), (1, 6)):
                return f'x87_environment(c,{a},{int(k == 6)});'
            if (op, k) == (1, 5):
                return f'c->cw=LD16({a});'
            if (op, k) in ((1, 7), (5, 7)):
                return f'ST16({a},{"c->cw" if op == 1 else "x87_status(c)"});'
            if k == 0 or (op, k) in ((3, 5), (7, 5)):
                return f'x87_push(c,{a},{kind});'
            if k in (1, 2, 3) and (op, k) != (1, 1) or (op, k) in ((3, 7), (7, 7)):
                return f'x87_store(c,{a},{kind},{int(k != 2)},{int(k == 1)});'
            raise Unsupported(i.mnemonic)
        s = b[1] & 7
        if op in (0, 4, 6):
            if op == 6 and b[1] == 0xD9:
                return 'x87_register(c,3,1,0,2);'
            if op and k in (2, 3):
                raise Unsupported(i.mnemonic)
            return f'x87_register(c,{k},{s},{int(op > 0)},{int(op == 6 or k == 3)});'
        if op == 1:
            if k < 2:
                return f'x87_copy(c,{s},{k});'
            if b[1] in (0xE0, 0xE1, 0xE4, 0xE5, *range(0xE8, 0xEF), 0xF4, 0xF5, 0xF6, 0xF7, 0xF8, 0xFA, 0xFC, 0xFD):
                return f'x87_misc(c,{b[1]:#x});'
            if b[1] == 0xD0:
                return ''
        if op in (2, 3) and k < 4:
            return f'if({"!" if op == 3 else ""}({("cf", "zf", "cf|zf", "pf")[k]}))x87_copy(c,{s},4);'
        if b == b'\xda\xe9':
            return 'x87_register(c,3,1,0,2);'
        if op == 3 and s in (2, 3) and k == 4:
            return 'c->sw=0;' + ('c->cw=0x37f;c->top=0;' if s == 3 else '')
        if op in (3, 7) and k in (5, 6):
            return f'{{uint32_t t_=x87_compare(c,{s},{int(op == 7)});zf=t_&1;pf=t_>>1&1;cf=t_>>2;of=sf=0;}}'
        if op == 5:
            return {0: '', 2: f'x87_copy(c,{s},2);', 3: f'x87_copy(c,{s},3);', 4: f'x87_register(c,2,{s},0,0);',
                    5: f'x87_register(c,3,{s},0,1);'}[k]
        if b == b'\xdf\xe0':
            return 'rax=(rax&~UINT64_C(0xffff))|x87_status(c);'
        raise Unsupported(i.mnemonic)

    def legacy(self, i, m):
        """SSE without the VEX prefix: the first operand is also a source, and the upper half stays."""
        ops, reg0 = i.operands, self.isreg(i, 0)
        d = f'v{self.vreg(i, 0)[0]}[0]' if reg0 and i.reg_name(ops[0].reg).startswith('xmm') else None
        wide = lambda size: self.v(i, 1, 0, size)
        if m in ('movss', 'movsd') and d and self.isreg(i, 1):
            return f'{d}={m}({d},{self.v(i, 1)});'
        if d and m in ('movss', 'movsd'):
            return f'{d}={wide(4 if m == "movss" else 8)};'
        if d and m in ('movups', 'movaps', 'movupd', 'movapd', 'movdqu', 'movdqa'):
            return f'{d}={self.v(i, 1)};'
        if d and m in ('movd', 'movq'):
            if self.isreg(i, 1):
                return f'{d}=' + (f'lowq({self.v(i, 1)});' if i.reg_name(ops[1].reg).startswith('xmm') else f'fromg({self.get(i, 1)});')
            return f'{d}={wide(4 if m == "movd" else 8)};'
        if d and m in BIN | set(SCALAR_UN):
            size = SCALAR_UN.get(m) or {'ss': 4, 'sd': 8}.get(m[-2:] if m[0] != 'p' else '')
            return f'{d}={m}({d},{wide(size)});'
        if d and m in ('cvtsi2ss', 'cvtsi2sd'):
            f, t, c = ('movss', 'FROMF', 'float') if m[-1] == 's' else ('movsd', 'FROMD', 'double')
            return f'{d}={f}({d},{t}(({c})(S{ops[1].size * 8}){self.get(i, 1)}));'
        if d and m == 'insertq':
            how = f'{ops[2].imm},{ops[3].imm}' if len(ops) == 4 else f'EXT8({self.v(i, 1)},8),EXT8({self.v(i, 1)},9)'
            return f'{d}=insertq({d},{self.v(i, 1)},{how});'
        if not d or m in ('ucomiss', 'comiss', 'ucomisd', 'comisd'):
            return self.vec(i, m)  # only reads vector registers
        raise Unsupported(m)

    def vec(self, i, m):
        ops, v = i.operands, lambda k, h=0, size=None: self.v(i, k, h, size)
        imm = ops[-1].imm if ops[-1].type == x86.X86_OP_IMM else None
        reg0 = self.isreg(i, 0)
        wide = any(o.type == x86.X86_OP_REG and i.reg_name(o.reg).startswith('ymm') for o in ops)
        if m in ('movups', 'movaps', 'movupd', 'movapd', 'movdqu', 'movdqa', 'lddqu', 'movntps', 'movntdq', 'movntpd', 'movntdqa'):
            return self.halves(i, lambda h: v(1, h)) if reg0 else self.stv(i, 1)
        if m in ('movss', 'movsd'):
            w = 4 if m == 'movss' else 8
            if not reg0:
                return f'STV{w}({self.ea(ops[0], i)},{v(1)});'
            return self.setv(i, v(1, 0, w) if len(ops) == 2 else f'{m}({v(1)},{v(2)})')
        if m in ('movd', 'movq'):
            w = 4 if m == 'movd' else 8
            if reg0 and i.reg_name(ops[0].reg).startswith('xmm'):
                if self.isreg(i, 1):
                    name = i.reg_name(ops[1].reg)
                    return self.setv(i, f'lowq({v(1)})' if name.startswith('xmm') else f'fromg({self.get(i, 1)})')
                return self.setv(i, v(1, 0, w))
            if not reg0:
                return f'STV{w}({self.ea(ops[0], i)},{v(1)});'
            return self.put(i, 0, f'EXT{w * 8}({v(1)},0)')
        if m in ('movlps', 'movlpd', 'movhps', 'movhpd'):
            hi = m[3] == 'h'
            if not reg0:
                return f'ST64({self.ea(ops[0], i)},EXT64({v(1)},{int(hi)}));'
            return self.setv(i, f'{"unpcklpd" if hi else "movsd"}({v(1)},{v(2, 0, 8)})')
        if m == 'movhlps':
            return self.setv(i, f'unpckhpd({v(2)},{v(1)})')
        if m == 'movlhps':
            return self.setv(i, f'unpcklpd({v(1)},{v(2)})')
        if m in BIN:
            scalar = m[-2:] in ('ss', 'sd') and m not in ('pabsd',) and m[0] != 'p'
            size = (4 if m[-1] == 's' else 8) if scalar else None
            if scalar:
                return self.setv(i, f'{m}({v(1)},{v(2, 0, size)})')
            if wide and m[0] == 'p':
                raise Unsupported('avx2')
            if len(ops) == 2:
                raise Unsupported(m + ' 2 operands')
            same = self.isreg(i, 1) and self.isreg(i, 2) and ops[1].reg == ops[2].reg
            if same and m in ('xorps', 'xorpd', 'pxor'):
                return self.setv(i, 'ZERO')
            return self.halves(i, lambda h: f'{m}({v(1, h)},{v(2, h)})')
        if m in UN:
            if m == 'movddup' and not wide:
                return self.setv(i, f'movddup({v(1, 0, 8)})')
            return self.halves(i, lambda h: f'{m}({v(1, h)})')
        if m in SCALAR_UN:
            return self.setv(i, f'{m}({v(1)},{v(2, 0, SCALAR_UN[m])})')
        cmp = re.fullmatch(r'cmp(\w+?)(ps|pd|ss|sd)', m)
        if cmp and cmp[1] in CMP:
            k, t = cmp[1], cmp[2]
            if t[0] == 's':
                return self.setv(i, f'mov{t}({v(1)},cmp_{k}_p{t[1]}({v(1)},{v(2, 0, 4 if t == "ss" else 8)}))')
            return self.halves(i, lambda h: f'cmp_{k}_{t}({v(1, h)},{v(2, h)})')
        if m in ('ucomiss', 'comiss', 'ucomisd', 'comisd'):
            t = 'float' if m[-1] == 's' else 'double'
            e = 'F0' if m[-1] == 's' else 'D0'
            w = 4 if m[-1] == 's' else 8
            return (f'{{{t} a_={e}({v(0)}),b_={e}({v(1, 0, w)});uint8_t u_=a_!=a_||b_!=b_;'
                    'zf=u_||a_==b_;cf=u_||a_<b_;pf=u_;of=sf=0;}')
        if m in ('cvtsi2ss', 'cvtsi2sd'):
            f, t = ('movss', 'FROMF') if m[-1] == 's' else ('movsd', 'FROMD')
            c = 'float' if m[-1] == 's' else 'double'
            return self.setv(i, f'{f}({v(1)},{t}(({c})(S{ops[2].size * 8}){self.get(i, 2)}))')
        if m in ('cvttss2si', 'cvtss2si', 'cvttsd2si', 'cvtsd2si'):
            s = m.replace('cvtt', 'cvt')[3:5] == 'ss'
            x = f'(double)F0({v(1, 0, 4)})' if s else f'D0({v(1, 0, 8)})'
            x = x if m[3] == 't' else f'NEAREST({x})'
            return self.put(i, 0, f'TOI{ops[0].size * 8}({x})')
        if m == 'cvtps2pd':
            if not wide:
                return self.setv(i, f'cvtps2pd({v(1, 0, 8)})')
            return f'{{V s_={v(1, 0, 16)};{self.setv(i, "cvtps2pd(s_)", "cvtps2pd(unpckhpd(s_,s_))")}}}'
        if m == 'cvtpd2ps' and not wide:
            return self.setv(i, f'cvtpd2ps({v(1)})')
        if m == 'cvtdq2pd':
            if not wide:
                return self.setv(i, f'cvtdq2pd({v(1, 0, 8)})')
            return f'{{V s_={v(1, 0, 16)};{self.setv(i, "cvtdq2pd(s_)", "cvtdq2pd(unpckhpd(s_,s_))")}}}'
        if m == 'cvtpd2ps' and self.isreg(i, 1):
            return self.setv(i, f'unpcklpd(cvtpd2ps({v(1)}),cvtpd2ps({v(1, 1)}))')
        if m in ('cvttpd2dq', 'cvtpd2dq') and self.isreg(i, 1):
            f = m.replace('cvtt', 'cvt')
            r = lambda h: f'{f}({v(1, h)},{int(m == "cvttpd2dq")})'
            return self.setv(i, f'unpcklpd({r(0)},{r(1)})' if wide else r(0))
        if m in IMM2:
            if m == 'insertps':
                src = v(2) if self.isreg(i, 2) else v(2, 0, 4)
                return self.setv(i, f'INSERTPS({v(1)},{src},{imm if self.isreg(i, 2) else imm & 0x3f})')
            if m in ('roundss', 'roundsd'):
                return self.setv(i, f'mov{m[5:]}({v(1)},ROUNDP{m[6].upper()}({v(2, 0, 4 if m[6] == "s" else 8)},{imm}))')
            return self.halves(i, lambda h: f'{m.upper()}({v(1, h)},{v(2, h)},{imm})')
        if m in IMM1:
            return self.halves(i, lambda h: f'{m.upper()}({v(1, h)},{imm})')
        if m == 'permilps' or m == 'permilpd':
            t = m[-2:]
            if imm is None:
                return self.halves(i, lambda h: f'{m}v({v(1, h)},{v(2, h)})')
            return self.halves(i, lambda h: f'PSHUFD({v(1, h)},{imm})' if t == 'ps' else
                               f'SHUFPD({v(1, h)},{v(1, h)},{imm >> 2 * h & 3})')
        if m == 'shufpd':
            return self.halves(i, lambda h: f'SHUFPD({v(1, h)},{v(2, h)},{imm >> 2 * h & 3})')
        if m in ('blendps', 'blendpd'):
            b = 4 if m[-1] == 's' else 2
            return self.halves(i, lambda h: f'BLENDP{m[-1].upper()}({v(1, h)},{v(2, h)},{imm >> b * h & (1 << b) - 1})')
        if m in ('blendvps', 'blendvpd', 'pblendvb'):
            return self.halves(i, lambda h: f'{m}({v(1, h)},{v(2, h)},{v(3, h)})')
        if m in SHIFT:
            if imm is not None:
                return self.halves(i, lambda h: f'{m}({v(1, h)},{imm})')
            return self.setv(i, f'{m}({v(1)},SHCOUNT({v(2, 0, 16)}))')
        if m in ('pslldq', 'psrldq'):
            z = f'PALIGNR({v(1)},ZERO,{16 - min(imm, 16)})' if m == 'pslldq' else f'PALIGNR(ZERO,{v(1)},{min(imm, 16)})'
            return self.setv(i, z)
        if m in ('maskmovps', 'maskmovpd'):
            w = 32 if m[-1] == 's' else 64
            if reg0:
                return self.halves(i, lambda h: f'maskload{w}({self.ea(ops[2], i)}+{16 * h},{v(1, h)})')
            return f'{{uint64_t p_={self.ea(ops[0], i)};' + ''.join(
                f'maskstore{w}(p_+{16 * h},{v(1, h)},{v(2, h)});' for h in range(1 + wide)) + '}'
        if m == 'cvtph2ps':
            if not wide:
                return self.setv(i, f'cvtph2ps({v(1, 0, 8)})')
            return f'{{V s_={v(1, 0, 16)};{self.setv(i, "cvtph2ps(s_)", "cvtph2ps(unpckhpd(s_,s_))")}}}'
        if m == 'cvtps2ph':
            e = f'cvtps2ph({v(1)},{imm})'
            if wide:
                e = f'unpcklpd({e},cvtps2ph({v(1, 1)},{imm}))'
            return self.setv(i, e) if reg0 else f'STV{16 if wide else 8}({self.ea(ops[0], i)},{e});'
        if m == 'broadcastss':
            return f'{{V s_={v(1, 0, 4)};{self.halves(i, lambda h: "PSHUFD(s_,0)")}}}'
        if m == 'broadcastsd':
            return f'{{V s_={v(1, 0, 8)};{self.halves(i, lambda h: "movddup(s_)")}}}'
        if m in ('broadcastf128',):
            return f'{{V s_={v(1, 0, 16)};{self.setv(i, "s_", "s_")}}}'
        if m == 'insertf128':
            return self.setv(i, *((v(1), v(2, 0, 16)) if imm & 1 else (v(2, 0, 16), v(1, 1))))
        if m == 'extractf128':
            src = v(1, imm & 1)
            return self.setv(i, src) if reg0 else f'STV16({self.ea(ops[0], i)},{src});'
        if m == 'perm2f128':
            pick = lambda c: 'ZERO' if c & 8 else v(1 + (c >> 1 & 1), c & 1)
            return self.setv(i, pick(imm), pick(imm >> 4))
        if m in ('movmskps', 'movmskpd', 'pmovmskb'):
            bits = {'movmskps': 4, 'movmskpd': 2}.get(m)
            e = f'{m}({v(1)})' + (f'|{m}({v(1, 1)})<<{bits}' if wide else '')
            return self.put(i, 0, e)
        if m in ('ptest', 'testps', 'testpd'):
            sign = {'t': '', 's': 'SIGNS32', 'd': 'SIGNS64'}[m[-1]]
            both = lambda f: '|'.join(f'ANY({sign}({f}({v(0, h)},{v(1, h)})))' for h in range(1 + wide))
            return f'{{uint8_t z_=!({both("pand")}),c_=!({both("pandn")});zf=z_;cf=c_;of=sf=pf=0;}}'
        if m in ('pextrb', 'pextrw', 'pextrd', 'pextrq', 'extractps'):
            w = {'b': 8, 'w': 16, 'd': 32, 'q': 64, 's': 32}[m[-1]]
            e = f'EXT{w}({v(1)},{imm & (128 // w - 1)})'
            return self.put(i, 0, e) if reg0 else f'ST{w}({self.ea(ops[0], i)},{e});'
        if m in ('pinsrb', 'pinsrw', 'pinsrd', 'pinsrq'):
            w = {'b': 8, 'w': 16, 'd': 32, 'q': 64}[m[-1]]
            src = self.get(i, 2) if self.isreg(i, 2) else f'LD{w}({self.ea(ops[2], i)})'
            return self.setv(i, f'INS{w}({v(1)},{imm & (128 // w - 1)},{src})')
        if m in ('pcmpestri', 'pcmpistri', 'pcmpestrm', 'pcmpistrm'):
            implicit = m[4] == 'i'
            mode = imm | (0x100 if implicit else 0)
            size = '0,0' if implicit else '(int32_t)rax,(int32_t)rdx'
            n = 8 if imm & 1 else 16
            index = f'r_?{"31-__builtin_clz(r_)" if imm & 0x40 else "__builtin_ctz(r_)"}:{n}'
            out = f'rcx={index};' if m[-1] == 'i' else f'v0[0]=pcmpmask(r_,{imm});v0[1]=ZERO;'
            return (f'{{uint32_t f_,r_=pcmpstr({v(0)},{v(1, 0, 16)},{size},{mode},&f_);{out}'
                    'zf=f_&1;sf=f_>>1&1;of=f_>>2&1;cf=f_>>3;pf=0;}')
        if m in ('aesenc', 'aesdec', 'aesenclast', 'aesdeclast'):
            return self.setv(i, f'aes({v(1)},{v(2)},{int(m[3] == "d") + 2 * m.endswith("last")})')
        if m == 'aesimc':
            return self.setv(i, f'aes({v(1)},ZERO,4)')
        if m == 'aeskeygenassist':
            return self.setv(i, f'aeskeygenassist({v(1)},{imm})')
        if m == 'pclmulqdq':
            return self.setv(i, f'pclmulqdq({v(1)},{v(2)},{imm})')
        if m == 'phminposuw':
            return self.setv(i, f'phminposuw({v(1)})')
        raise Unsupported('v' + m)

    def c(self):
        """The function in C. Registers live in locals; around calls and at exits only what changed is stored to the
        context, and only what is read later is loaded back."""
        nodes, following = [], None  # [address or None, C, addresses it can continue at]
        for i in self.insns:
            if following is not None and following != i.address:
                nodes.append(self.bridge(following))
            text = self.one(i)
            last = i.mnemonic in ('ret', 'jmp', 'ud2', 'hlt', 'int3', 'int')
            following = None if last else i.address + i.size
            nodes.append([i.address, text, [int(t, 16) for t in GOTO.findall(text)]])
            if i.address in self.after:
                nodes.append([None, self.after[i.address], []])
        if following is not None:
            # after a call that does not return, or on into the next function
            nodes.append(self.bridge(following))
        named = {int(k) for n in nodes for k in VECTOR.findall(n[1])}
        zero = ''.join(f'v{k}[1]=ZERO;' if k in named else f'wasm_v128_store(c->ymm[{k}]+4,ZERO);' for k in range(16))
        for n in nodes:
            if n[1] == 'ZEROUPPER':
                n[1] = zero
        if self.insns[0].address != self.start:
            self.targets.add(self.start)
        text, live = place_spills(nodes, self.targets)
        entry = spill(next(x for x, n in zip(live, nodes) if n[0] == self.start), True)
        gpr = [r for r in R64 if re.search(rf'\b{r}\b', text)]
        declare = ''.join(f'uint64_t {r}=0;' for r in gpr) + ''.join(f'V v{k}[2]={{ZERO,ZERO}};' for k in sorted(named))
        return (f'void F_{self.start:x}(Ctx*c){{{declare}uint8_t cf=0,zf=0,sf=0,of=0,pf=0;'
                f'(void)cf;(void)zf;(void)sf;(void)of;(void)pf;{entry}'
                + (f'goto L{self.start:x};' if self.insns[0].address != self.start else '') + f'\n{text}\n}}\n')

    def bridge(self, target):
        self.targets.add(target)
        return [None, f'goto L{target:x};', [target]] if target in self.own else [None, self.go(target), []]


GOTO = re.compile(r'goto L([0-9a-f]+);')
VECTOR = re.compile(r'\bv(\d+)\[')
NAME = re.compile(r'\b(?:(r(?:[a-d]x|[sb]p|[sd]i|8|9|1[0-5]))\b|v(\d+)\[([01])\])(\s*(?:[-+|&]?=(?!=)|--))?')
UNIT = {r: k for k, r in enumerate(R64)}  # 16 registers, then the two halves of each vector register
BRANCHES = re.compile(r'\b(?:if|while|switch)\b|\?')


def effects(text):
    """(read, written, certainly overwritten without being read) of a statement, as bit sets."""
    read = written = 0
    for r, v, h, assign in NAME.findall(text):
        bit = 1 << (UNIT[r] if r else 16 + 2 * int(v) + int(h))
        if assign:
            written |= bit
        if assign.strip() != '=':
            read |= bit
    return read, written, 0 if BRANCHES.search(text) else written & ~read


def spill(units, load):
    out = []
    while units:
        k = (units & -units).bit_length() - 1
        units &= units - 1
        if k < 16:
            out.append(f'{R64[k]}=c->gpr[{k}];' if load else f'c->gpr[{k}]={R64[k]};')
        else:
            n, h = divmod(k - 16, 2)
            at = f'c->ymm[{n}]' + ('+4' if h else '')
            out.append(f'v{n}[{h}]=wasm_v128_load({at});' if load else f'wasm_v128_store({at},v{n}[{h}]);')
    return ''.join(out)


def place_spills(nodes, targets):
    """Replaces the SAVE and LOAD marks of the nodes. Returns the C text and what to load on entry.

    A register is dirty where the context may not have its value. A save stores the dirty ones, which counts as
    reading them, so on every path to it the local is valid: written, or loaded after the last call."""
    n = len(nodes)
    index = {a: k for k, (a, _, _) in enumerate(nodes) if a is not None}
    info, successors = [], []
    for k, (_, text, jumps) in enumerate(nodes):
        call = 'LOAD' in text
        read, written, killed = effects(text)
        leaves = ('return;' in text or text.startswith('goto ')) and not text.startswith('if(')
        after = [index[t] for t in jumps]
        if not leaves and not (after and text.startswith('goto ')) and k + 1 < n and 'default:' not in text:
            after.append(k + 1)
        info.append((read, written, killed, 'SAVE' in text, call))
        successors.append(after)
    dirty = [0] * n  # forward: what may be dirty before each node
    work, queued = list(range(n - 1, -1, -1)), [True] * n
    while work:
        k = work.pop()
        queued[k] = False
        out = 0 if info[k][4] else dirty[k] | info[k][1]
        for t in successors[k]:
            if out & ~dirty[t]:
                dirty[t] |= out
                if not queued[t]:
                    queued[t] = True
                    work.append(t)
    before = [[] for _ in range(n)]
    for k in range(n):
        for t in successors[k]:
            before[t].append(k)
    live, after = [0] * n, [0] * n  # backward: which locals are still read, before and after each node
    work, queued = list(range(n)), [True] * n
    while work:
        k = work.pop()
        queued[k] = False
        read, written, killed, saves, call = info[k]
        out = 0
        for t in successors[k]:
            out |= live[t]
        after[k] = out
        need = read | (0 if call else out & ~killed)
        if saves:
            need |= (dirty[k] | written) & ~killed
        if need != live[k]:
            live[k] = need
            for t in before[k]:
                if not queued[t]:
                    queued[t] = True
                    work.append(t)
    lines = []
    for k, (address, text, _) in enumerate(nodes):
        read, written, _, saves, call = info[k]
        if saves:
            text = text.replace('SAVE', spill(dirty[k] | written, False))
        if call:
            text = text.replace('LOAD', spill(after[k], True))
        lines.append((f'L{address:x}:;' if address in targets else '') + text)
    return '\n'.join(lines), live


class Program:
    """The executable's code: finds each function's reachable instructions and jump tables."""

    names, STUBS, never = (), 0, frozenset()
    NEVER = 'Ou3iL1abvng#'  # __stack_chk_fail

    def __init__(self, path):
        data = feasibility.load(path)
        segs = feasibility.segments(data)
        self.image = image(data, segs)
        self.code = [(s['va'], s['va'] + s['filesz']) for s in segs if s['type'] == 1 and s['flags'] & 1]
        self.listed = dict(feasibility.functions(data, segs))
        self.starts = sorted(self.listed)
        self.md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        self.md.detail = True
        self.never = self.slots(data, segs, self.NEVER)

    @staticmethod
    def slots(data, segs, name):
        """Where the program keeps the addresses of the imports whose name starts like that."""
        at = {s['type']: s for s in segs}
        if 2 not in at or 0x61000000 not in at:
            return frozenset()
        d, base = at[2], at[0x61000000]['offset']
        tags = dict(struct.iter_unpack('<QQ', data[d['offset']:d['offset'] + d['filesz'] // 16 * 16]))
        get = lambda tag: base + tags[tag]
        found = set()
        for offset, info, _ in struct.iter_unpack('<QQq', data[get(0x61000029):get(0x61000029) + tags[0x6100002d]]):
            symbol, = struct.unpack_from('<I', data, get(0x61000039) + 24 * (info >> 32))
            if data.startswith(name.encode(), get(0x61000035) + symbol):
                found.add(offset)
        return frozenset(found)

    def in_code(self, a):
        return any(lo <= a < hi for lo, hi in self.code)

    def limit(self, start):
        """Where the function at start ends, at most: its listed end, its container's, or the next start."""
        if start in self.listed:
            return start + self.listed[start]
        k = bisect.bisect_right(self.starts, start)
        if k and start < self.starts[k - 1] + self.listed[self.starts[k - 1]]:
            return self.starts[k - 1] + self.listed[self.starts[k - 1]]
        end = next(hi for lo, hi in self.code if lo <= start < hi)
        return min(self.starts[k] if k < len(self.starts) else end, start + 0x4000)

    def table(self, at, lo, hi, end):
        """Targets of a table of 32-bit offsets relative to itself, as long as they stay in the function."""
        out = []
        while at + 4 * len(out) + 4 <= min(len(self.image), end) and len(out) < 4096:
            t = at + struct.unpack_from('<i', self.image, at + 4 * len(out))[0]
            if not lo <= t < hi:
                break
            out.append(t)
        return out

    def ends(self, target):
        """A call to target never comes back: the check of the stack's guard, which only calls when it has failed."""
        i = next(self.md.disasm(self.image[target:target + 16], target), None) if self.in_code(target) else None
        if not i or i.mnemonic != 'jmp' or i.operands[0].type != x86.X86_OP_MEM or i.operands[0].mem.base != x86.X86_REG_RIP:
            return False
        slot = i.address + i.size + i.operands[0].mem.disp
        if slot in self.never:
            return True
        value, = struct.unpack_from('<Q', self.image, slot)
        k = (value - self.STUBS) // 16 if self.names else -1
        return 0 <= k < len(self.names) and self.names[k].startswith(self.NEVER)

    def walk(self, start, lo, hi, found, inside):
        """walk_, and when that runs into something else, again without what follows a call that never comes back:
        a function's jump tables may be there."""
        return self.walk_(start, lo, hi, found, inside, False) or self.walk_(start, lo, hi, found, inside, True)

    def walk_(self, start, lo, hi, found, inside, ends):
        """Adds the instructions reachable from start. False, adding nothing, if they cut across known ones.

        found: address -> instruction. inside: the addresses in the middle of those instructions."""
        new, middle, work, leas, switch = {}, set(), [start], set(), False
        while work:
            at = work.pop()
            if at in found or at in new or not lo <= at < hi:
                continue
            for i in self.md.disasm(self.image[at:hi], at):
                if i.address in found or i.address in new:
                    break
                body = range(i.address + 1, i.address + i.size)
                if i.address in inside or i.address in middle or any(x in found or x in new for x in body):
                    return False
                if i.mnemonic.split()[-1] in NEVER:
                    return False
                new[i.address] = i
                middle.update(body)
                if i.group(capstone.CS_GRP_JUMP):
                    if i.operands[0].type == x86.X86_OP_IMM:
                        work.append(i.operands[0].imm)
                    else:
                        switch |= i.operands[0].type == x86.X86_OP_REG
                    if i.mnemonic == 'jmp':
                        break
                elif i.mnemonic in ('ret', 'ud2', 'hlt'):
                    break
                elif ends and i.mnemonic == 'call' and i.operands[0].type == x86.X86_OP_IMM and self.ends(i.operands[0].imm):
                    break
                if i.mnemonic == 'lea' and i.operands[1].mem.base == x86.X86_REG_RIP:
                    leas.add(i.address + i.size + i.operands[1].mem.disp)
        found.update(new)
        inside |= middle
        return leas, switch

    def function(self, start, known):
        lo, hi = start, self.limit(start)
        found, inside, tables, leas, switch, read = {}, set(), set(), set(), False, set()
        first = self.walk(start, lo, hi, found, inside)
        if first is False:
            raise Unsupported('not code')
        leas, switch = first
        # where tables may begin, in the code not reached yet too: a table often follows another
        starts = {i.address + i.size + i.operands[1].mem.disp for i in self.md.disasm(self.image[lo:hi], lo)
                  if i.mnemonic == 'lea' and i.operands[1].mem.base == x86.X86_REG_RIP} if switch else ()
        while switch:
            waiting = sorted(at for at in leas - read if 0 <= at < len(self.image))
            if not waiting:
                break
            at = waiting[0]
            read.add(at)
            # a table ends where the next one begins, or at the first target that is not an instruction
            end = min((x for x in leas.union(starts) if x > at), default=len(self.image))
            for t in self.table(at, lo, hi, end):
                if t not in found:
                    more = t not in inside and self.walk(t, lo, hi, found, inside)
                    if not more:
                        break
                    leas |= more[0]
                tables.add(t)
        insns = [found[a] for a in sorted(found)]
        if not insns:
            raise Unsupported('no code')
        return Function(start, insns, sorted(t for t in tables if t in found), known)


class Linked(Program):
    """The program linked with its bundled modules by scripts/link_modules.py (folder: boot-linked.bin, game/)."""

    STUBS = 0x1E000000  # the address of import k is STUBS + 16 k; variables are at DATA + 64 k
    DATA = 0x1E800000
    MODULES = 'libc.prx', 'libSceFios2.prx', 'libSceNpToolkit2.prx'
    # libc functions the runtime serves itself, as the native port does (src/runtime.c)
    HOST = set("""bzQExy189ZI 8G2LB+A3rzg tsvEmnenz48 uMei1W9uyNo H2e8t5ScQGc 3GPpjQdAMTw 9rAeANT2tyE 2emaaluWzUw
        8zTFvBIAIN8 Q3VBxCXhUHs +P6FRGH4LfA DfivPArhucg j4ViWNHEgww""".split())

    def __init__(self, folder):
        from prepare import parse_self
        folder = pathlib.Path(folder)
        raw, pos = (folder / 'boot-linked.bin').read_bytes(), 0

        def take(fmt):
            nonlocal pos
            values = struct.unpack_from(fmt, raw, pos)
            pos += struct.calcsize(fmt)
            return values
        magic, size, self.entry, ns, nr, ni, _ = take('<8s6Q')
        if magic != b'BBPROBE5':
            raise ValueError('boot-linked.bin: unexpected format')
        self.procparam, = take('<Q')
        self.tls = take('<4Q')
        self.modules = [take('<7Q') for _ in range(take('<Q')[0])]
        bindings = {k: value for k, value, _ in [take('<3Q') for _ in range(take('<Q')[0])]}
        segments = [take('<3Q') for _ in range(ns)]
        self.names = [take('<128s')[0].split(b'\0')[0].decode() for _ in range(ni)]
        relocations = [take('<QQqq') for _ in range(nr)]
        out = bytearray(raw[pos:pos + size])
        self.code = [(a, a + n) for a, n, flags in segments if flags & 1]
        pointers = {self.entry} | {m[2] for m in self.modules}
        for target, kind, a, b in relocations:
            if kind == 0:
                value = IMAGE + a
                pointers.add(a)
            elif a in bindings and self.names[a].split('#')[0] not in self.HOST:
                value = IMAGE + bindings[a] + b
                if kind == 1:
                    pointers.add(bindings[a])
            else:
                value = (self.STUBS + 16 * a if kind == 1 else self.DATA + 64 * a) + b
            struct.pack_into('<Q', out, target, value & 2 ** 64 - 1)
        for at, old, new in PATCHES:
            if out[at:at + len(old) // 2].hex() == old:
                out[at:at + len(new) // 2] = bytes.fromhex(new)
        self.options, mods = options.load(folder)
        self.after = options.after_of(folder)
        self.sites = sorted(at for values in self.options.values() for lines in values.values() for at, _ in lines)
        for at, data in mods:
            out[at:at + len(data)] = data
        self.image, self.listed = bytes(out), {}
        files = [(0, folder / 'game/eboot.bin')] + [
            (m[0], folder / 'game/sce_module' / f) for m, f in zip(self.modules, self.MODULES, strict=True)]
        spans = []
        for base, path in files:
            elf = bytes(parse_self(path.read_bytes())[0])
            found = feasibility.functions(elf, feasibility.segments(elf))
            self.listed.update({base + a: n for a, n in found})
            spans.append((base + found[0][0], base + max(a + n for a, n in found)))
        self.starts = sorted(self.listed)
        self.md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        self.md.detail = True
        # code that only a pointer names: between functions, never inside one (those are labels) or in constant data
        self.seeds = ({self.entry} | {m[2] for m in self.modules}) - set(self.listed)
        for a in pointers - set(self.listed):
            k = bisect.bisect_right(self.starts, a) - 1
            inside = k >= 0 and a < self.starts[k] + self.listed[self.starts[k]]
            if not inside and any(lo <= a < hi for lo, hi in spans):
                self.seeds.add(a)


def image(data, segs):
    """The program as loaded at IMAGE, with its base-relative relocations applied."""
    load = [s for s in segs if s['type'] in (1, 0x61000010)]
    out = bytearray(max(s['va'] + s['memsz'] for s in load))
    for s in load:
        out[s['va']:s['va'] + s['filesz']] = data[s['offset']:s['offset'] + s['filesz']]
    dynamic = next((s for s in segs if s['type'] == 2), None)
    if dynamic:
        tags = dict(struct.iter_unpack('<QQ', data[dynamic['offset']:dynamic['offset'] + dynamic['filesz'] // 16 * 16]))
        sce = next((s for s in segs if s['type'] == 0x61000000), None)
        if sce:
            at, size, source = tags.get(0x6100002F, 0) + sce['offset'], tags.get(0x61000031, 0), data
        else:
            at, size, source = tags.get(7, 0), tags.get(8, 0), bytes(out)
        for target, info, addend in struct.iter_unpack('<QQq', source[at:at + size]):
            if info & 0xFFFFFFFF == 8:  # R_X86_64_RELATIVE
                struct.pack_into('<Q', out, target, IMAGE + addend & 2 ** 64 - 1)
    return bytes(out)


_program = _known = None


def _start(path, known=frozenset()):
    global _program, _known
    _program, _known = (Linked if pathlib.Path(path).is_dir() else Program)(path), known


def _discover(starts):
    """Code addresses these functions call or jump to that are not functions of the list."""
    out = set()
    for a in starts:
        try:
            f = _program.function(a, frozenset())
        except Unsupported:
            continue
        for i in f.insns:
            if (i.group(capstone.CS_GRP_CALL) or i.group(capstone.CS_GRP_JUMP)) and i.operands[0].type == x86.X86_OP_IMM:
                t = i.operands[0].imm
                if t not in f.own and t not in _program.listed and _program.in_code(t):
                    out.add(t)
        end = f.insns[-1].address + f.insns[-1].size
        if f.insns[-1].mnemonic not in ('ret', 'jmp', 'ud2', 'hlt') and end not in _program.listed and _program.in_code(end):
            out.add(end)
    return out


def _write(path, text):
    """Leaves an unchanged file alone, so that it is not compiled again."""
    if not path.exists() or path.read_text() != text:
        path.write_text(text, newline='\n')


# the engine's functions of the European 1.21 that boot.c does itself, and how they begin: kClearRenderTarget and
# kCopyTexture (gfx.h), LzmaDec_DecodeReal2 (lzma.h)
HOOKS = {0x13c9e40: ('hook_clear', '554889e54157415641554154534883'), 0x13cb1c0: ('hook_copy', '554889e54157415641554154534883'),
         0x15835c0: ('hook_lzma', '554157415641554154534883ec304989d048897c24c8')}
# those that coop.c is called before (the adventure for two) or calls: only a copy that has them all gets it
BEFORE = {0x9b1fc0: ('coop_load', '554889e54156534881ec300100004c8b35c350e5'), 0xfe17c0: ('coop_award', '554889e553504889fb4885f67443c683580d0000'),
          0xc2e400: ('', '554889e54157415641554154534883ec28488b05'), 0x94efa0: ('', '488b05314d16024885c07401c3554889e5534883'),
          0xc1d800: ('', '554889e5415741564154534883ec204c8b258298'), 0xbd5de0: ('', '554889e553504889fb488b3da8dced01488b07ff'),
          0x9c52c0: ('', '554889e54157415641554154534883ec18488b1d'), 0xf351a0: ('coop_arrival', '554889e5415741564154534889f34989fee8ea9d'),
          0xa1c270: ('coop_karts', '554889e54157415641554154534883ec284c8b3d'), 0xeacfd0: ('', '554889e553508a058c58be0184c00f84bd000000'),
          0xf9fb50: ('', '554889e54157415641554154534883ec18488b4f'), 0xc22550: ('', '554889e553504889fb488b43208b480c85c97f5d')}
coop = lambda image: all(image.startswith(bytes.fromhex(begins), a) for a, (_, begins) in BEFORE.items())
# numbers of the engine that suit the console's processor, not a computer's: where, what is there, what it becomes
PATCHES = [(0x14e610d, 'b807000000', 'b818000000'),   # Core/@archiveNumWorkItems, blocks of an archive in hand: 7 -> 24
           (0x14e6538, 'bec0030000', 'bef00f0000')]   # the job threads that decompress them: 4 (6 to 9) -> 8 (4 to 11)


def _changed(f, code):
    """Adds the function as each choice of the page changes it (options.py), and what picks one of them."""
    choices, sites = getattr(_program, 'options', {}), getattr(_program, 'sites', ())
    first, last = f.insns[0].address, f.insns[-1].address + f.insns[-1].size
    k = bisect.bisect_left(sites, first)
    if k == len(sites) or sites[k] >= last:
        return
    inside = lambda at: any(i.address <= at < i.address + i.size for i in f.insns)
    found = [(field, value, lines) for field, values in choices.items() for value, lines in values.items()
             if any(inside(at) for at, _ in lines)]
    if not found:
        return
    if len({field for field, _, _ in found}) > 1:
        raise ValueError(f'two choices change the function at {f.start:x}')
    image, pick = _program.image, ''
    for field, value, lines in found:
        changed = bytearray(image)
        for at, data in lines:
            changed[at:at + len(data)] = data
        _program.image = bytes(changed)
        try:
            g = _program.function(f.start, _known)
            g.after = {at: _program.after[at] for at, data in lines if not data}
        finally:
            _program.image = image
        text = g.c().replace(f'void F_{f.start:x}(', f'static void F_{f.start:x}_{value}(', 1)
        for number, k in options.NUMBERS.items():
            text = re.sub(rf'\bU?INT64_C\((?:{number}|{number:#x})\)|\b(?:{number}|{number:#x})(?:[uUlL]+\b|\b)', f'((uint64_t)settings[{k}])', text)
        for place, k in options.PLACES.items():
            text = text.replace(f'UINT64_C({IMAGE + place:#x})', f'((uint64_t)&settings[{k}])')
        code.insert(-1, text)
        pick += f'if(settings[{options.FIELDS[field]}]=={value}){{F_{f.start:x}_{value}(c);return;}}'
        yield g
    code[-1] = code[-1].replace(f'(Ctx*c){{', f'(Ctx*c){{{pick}', 1)


def _emit(job):
    path, starts = job
    code, used, info, missing = [], set(), [], collections.Counter()
    for a in starts:
        name, begins = HOOKS.get(a, ('', '')) if isinstance(_program, Linked) else ('', '')
        if name and _program.image.startswith(bytes.fromhex(begins), a):
            code.append(f'void {name}(Ctx*);void F_{a:x}(Ctx*c){{{name}(c);}}\n')
            info.append((a, 0, 0, False, False, False, [], True))
            continue
        try:
            f = _program.function(a, _known)
            code.append(f.c())
            used |= f.callees
            for g in _changed(f, code):
                used |= g.callees
            before = BEFORE.get(a, ('',))[0]
            if before and isinstance(_program, Linked) and coop(_program.image):
                code[-1] = f'void {before}(Ctx*);' + code[-1].replace(f'void F_{a:x}(Ctx*c){{', f'void F_{a:x}(Ctx*c){{{before}(c);', 1)
            info.append((a, f.size, len(f.insns), f.approx, f.varies, f.indirect, sorted(f.callees), True))
        except Unsupported as e:
            missing[str(e)] += 1
            code.append(f'void F_{a:x}(Ctx*c){{trap(c,UINT64_C({IMAGE + a:#x}));}}\n')
            info.append((a, 0, 0, False, False, False, [], False))
    declared = ''.join(f'void F_{a:x}(Ctx*);' for a in sorted(used | set(starts)))
    _write(pathlib.Path(path), '#include "x64rt.h"\n' + ('#include "shape.h"\n' if any('wider(' in t or 'over_racer(' in t for t in code) else '') + declared + '\n' + ''.join(code))
    return info, missing


def generate(path, out, jobs=8):
    """Writes image.bin, code/func_N.c, table.h, offsets.h. Returns (info per function, Counter of the unsupported)."""
    out = pathlib.Path(out)
    (out / 'code').mkdir(parents=True, exist_ok=True)
    program = (Linked if pathlib.Path(path).is_dir() else Program)(path)
    split = lambda xs, n: [xs[k:k + n] for k in range(0, len(xs), n)]
    extra = set(getattr(program, 'seeds', ()))
    fresh = program.starts + sorted(extra)
    with concurrent.futures.ProcessPoolExecutor(jobs, initializer=_start, initargs=(path,)) as pool:
        while fresh:
            found = set().union(*pool.map(_discover, split(fresh, 1500))) - extra
            extra |= found
            fresh = sorted(found)
    known = sorted(set(program.starts) | extra)
    blocks = collections.defaultdict(list)  # a file per 128 KiB of code: a change to one leaves the others alone
    for a in known:
        blocks[a >> 17].append(a)
    work = [(str(out / 'code' / f'func_{k}.c'), part) for k, part in sorted(blocks.items())]
    with concurrent.futures.ProcessPoolExecutor(jobs, initializer=_start, initargs=(path, frozenset(known))) as pool:
        parts = list(pool.map(_emit, work))
    current = {pathlib.Path(p).stem for p, _ in work}
    for old in (out / 'code').glob('func_*'):
        if old.stem not in current:
            old.unlink()
    info = [x for p in parts for x in p[0]]
    n = len(info)
    offsets = f'#define NFUNCS {n}\nstatic const uint32_t offsets[]={{' + ','.join(hex(f[0]) for f in info) + '};\n'
    _write(out / 'offsets.h', offsets)
    _write(out / 'table.h', offsets + ''.join(f'void F_{f[0]:x}(Ctx*);' for f in info) +
                                 '\nstatic void(*const wasm_funcs[])(Ctx*)={' + ','.join(f'F_{f[0]:x}' for f in info) + '};\n')
    (out / 'image.bin').write_bytes(program.image)
    return info, sum((p[1] for p in parts), collections.Counter())
