"""The translated shaders (translate.py's HLSL) -> WGSL, for WebGPU.

gcn2hlsl writes a small, regular part of HLSL: this reads exactly that, and stops at anything else.
What depends on the draw is left to the page (web/page/shaders.mjs), which puts a head before each program:
  - the texture functions (tN_sM_Sample...), since a slot may hold a color, a depth or an array texture;
  - the vertex inputs' types and how the varyings are interpolated.
WebGPU has no geometry stage. The game's two pairs that use one (the fur's) become functions, es() and gs(), of a
vertex program the page writes: it runs both for each corner a triangle may emit, and keeps that corner.
Constants come from one buffer: b_N is where constant buffer N of this draw starts in it.

usage: python wgsl.py <out>     (reads <out>/hlsl and <out>/gcn/index.json, writes <out>/shaders.pack)
"""
import json
import re
import struct
import sys
from collections import Counter
from multiprocessing import Pool
from pathlib import Path

TOKEN = re.compile(r'\s*(?:(0x[0-9a-fA-F]+u?|\d+\.\d*(?:[eE][-+]?\d+)?f?|\d+[eE][-+]?\d+f?|\d+u?f?)|([A-Za-z_]\w*)|'
                   r'(\+\+|<<|>>|<=|>=|==|!=|&&|\|\||[-+*/%&|^~!<>?:=(){}\[\],.;]))')
LEVELS = [('||',), ('&&',), ('|',), ('^',), ('&',), ('==', '!='), ('<', '>', '<=', '>='), ('<<', '>>'), ('+', '-'), ('*', '/', '%')]
CALLS = {'asfloat': 'F', 'asuint': 'U', 'uint': 'u32', 'int': 'i32', 'float': 'f32', 'bool': 'bool', 'float2': 'vec2f',
         'float3': 'vec3f', 'float4': 'vec4f', 'int2': 'vec2i', 'int3': 'vec3i', 'frac': 'fract', 'mad': 'mad', 'rcp': 'rcp',
         'rsqrt': 'inverseSqrt', 'countbits': 'countOneBits', 'reversebits': 'reverseBits', 'f16tof32': 'f16tof32',
         'f32tof16': 'f32tof16', 'ddx_fine': 'dpdxFine', 'ddy_fine': 'dpdyFine',
         **{n: n for n in 'abs ceil floor cos sin exp2 log2 max min saturate sqrt trunc cubeid cubesc cubetc cubema cubedir '
                          'cmp_class quad_swizzle quad_any ctr_swizzle ctr_in'.split()}}
FLOATS = {'float2', 'float3', 'float4'}
METHODS = ('Sample', 'SampleLevel', 'SampleGrad', 'Load', 'GatherCmpRed', 'CalculateLevelOfDetail', 'CalculateLevelOfDetailUnclamped')
TYPES = {'uint': 'u32', 'int': 'i32', 'bool': 'bool', 'float': 'f32', 'float2': 'vec2f', 'float3': 'vec3f', 'float4': 'vec4f'}

PRELUDE = """diagnostic(off, derivative_uniformity);
struct Info { vb: array<vec4u, 4>, vswz: array<vec4u, 8>, vin: array<vec4u, 8>, pb: array<vec4u, 4>, pswz: array<vec4u, 8> }
@group(0) @binding(0) var<uniform> info: Info;
@group(0) @binding(1) var<storage, read> consts: array<vec4u>;
fn F(x: u32) -> f32 { return bitcast<f32>(x); }
fn U(x: f32) -> u32 { return bitcast<u32>(x); }
fn mad(a: f32, b: f32, c: f32) -> f32 { return a * b + c; }
fn rcp(a: f32) -> f32 { return 1.0 / a; }
fn f16tof32(x: u32) -> f32 { return unpack2x16float(x).x; }
fn f32tof16(x: f32) -> u32 { return pack2x16float(vec2f(x, 0.0)) & 0xffffu; }
fn cubeface(x: f32, y: f32, z: f32) -> u32 {
  let a = abs(vec3f(x, y, z));
  if (a.z >= a.x && a.z >= a.y) { return select(4u, 5u, z < 0.0); }
  if (a.y >= a.x) { return select(2u, 3u, y < 0.0); }
  return select(0u, 1u, x < 0.0); }
fn cubeid(x: f32, y: f32, z: f32) -> f32 { return f32(cubeface(x, y, z)); }
fn cubesc(x: f32, y: f32, z: f32) -> f32 { switch cubeface(x, y, z) { case 0u: { return -z; } case 1u: { return z; } case 5u: { return -x; } default: { return x; } } }
fn cubetc(x: f32, y: f32, z: f32) -> f32 { switch cubeface(x, y, z) { case 2u: { return z; } case 3u: { return -z; } default: { return -y; } } }
fn cubema(x: f32, y: f32, z: f32) -> f32 { return 2.0 * select(select(x, y, cubeface(x, y, z) >= 2u), z, cubeface(x, y, z) >= 4u); }
fn cubedir(u: f32, v: f32, f: f32) -> vec3f { let s = 2.0 * u - 1.0; let t = 2.0 * v - 1.0;
  switch u32(f + 0.5) { case 0u: { return vec3f(1.0, -t, -s); } case 1u: { return vec3f(-1.0, -t, s); } case 2u: { return vec3f(s, 1.0, t); }
    case 3u: { return vec3f(s, -1.0, -t); } case 4u: { return vec3f(s, -t, 1.0); } default: { return vec3f(-s, -t, -1.0); } } }
fn cmp_class(v: f32, m: u32) -> bool { let u = U(v); let neg = (u >> 31u) != 0u; let e = (u >> 23u) & 0xffu; let f = u & 0x7fffffu;
  var bit = select(256u, 8u, neg);
  if (e == 0xffu) { bit = select(select(512u, 4u, neg), 3u, f != 0u); } else if (e == 0u) { bit = select(select(64u, 32u, neg), select(128u, 16u, neg), f != 0u); }
  return (m & bit) != 0u; }
fn sel(v: vec4f, c: u32) -> f32 { if (c == 0u) { return 0.0; } if (c == 1u) { return 1.0; } return v[(c - 2u) & 3u]; }
fn ctr_swizzle(v: vec4f, s: u32) -> vec4f { if (s == 0u) { return v; } return vec4f(sel(v, s & 7u), sel(v, (s >> 3u) & 7u), sel(v, (s >> 6u) & 7u), sel(v, (s >> 9u) & 7u)); }
"""
PIXEL = """fn quad_swizzle(v: f32, perm: u32, lane: u32) -> f32 { let dx = dpdxFine(v); let dy = dpdyFine(v); let src = (perm >> (lane * 2u)) & 3u; var r = v;
  if (((src ^ lane) & 1u) != 0u) { r += select(dx, -dx, (lane & 1u) != 0u); } if (((src ^ lane) & 2u) != 0u) { r += select(dy, -dy, (lane & 2u) != 0u); } return r; }
fn quad_any(c: bool) -> bool { let v = select(0.0, 1.0, c); let r = select(0.0, 1.0, v != 0.0 || dpdxFine(v) != 0.0); return r != 0.0 || dpdyFine(r) != 0.0; }
"""
VERTEX = """fn ctr_in(u: u32, sem: u32) -> u32 { let m = info.vin[sem >> 2u][sem & 3u]; if (m == 1u) { return U(f32(u)); } if (m == 2u) { return U(f32(i32(u))); } return u; }
"""


class Body:
    """Reads the statements of main()."""

    def __init__(self, text, vertex):
        self.vertex, self.ops, self.at, self.out = vertex, set(), 0, []
        self.t = []
        end = len(text.rstrip())
        at = 0
        while at < end:
            m = TOKEN.match(text, at)
            if not m:
                raise ValueError(f'unreadable: {text[at:at + 40]!r}')
            self.t.append(m.group(m.lastindex))
            at = m.end()
        self.t.append('')

    def next(self):
        self.at += 1
        return self.t[self.at - 1]

    def take(self, what):
        if self.t[self.at] != what:
            raise ValueError(f'{what!r} expected at {" ".join(self.t[max(0, self.at - 8):self.at + 8])}')
        self.at += 1

    # expressions -----------------------------------------------------------------
    def expr(self):
        c = self.binary(0)
        if self.t[self.at] != '?':
            return c
        self.at += 1
        a = self.expr()
        self.take(':')
        b = self.expr()
        return f'select({b}, {a}, {c})'

    def binary(self, level):
        if level == len(LEVELS):
            return self.unary()
        a = self.binary(level + 1)
        while self.t[self.at] in LEVELS[level]:
            op = self.next()
            b = self.binary(level + 1)
            a = f'({a} {op} {b})'
        return a

    def unary(self):
        if self.t[self.at] in ('-', '!', '~'):
            op = self.next()
            return f'({op}{self.unary()})'
        return self.postfix()

    def arguments(self):
        self.take('(')
        args = []
        while self.t[self.at] != ')':
            args.append(self.expr())
            if self.t[self.at] == ',':
                self.at += 1
        self.at += 1
        return args

    def postfix(self):
        w = self.next()
        if w == '(':
            e = self.expr()
            self.take(')')
        elif w[0].isdigit():
            e = w[:-1] if w[-1] == 'f' and not w.startswith('0x') else w
            if e[-1] == '.':
                e += '0'
        elif w == 'IN' and self.t[self.at] == '[':  # a geometry program's three corners
            e = 'corners'
        elif w == 'IN':
            self.take('.')
            e = 'i_' + self.next()
            if self.vertex and e[2] == 'a':
                e = f'bitcast<vec4f>({e})'
        elif re.fullmatch(r'cb\d+', w):
            self.take('[')
            index = self.expr()
            self.take(']')
            e = f'consts[b_{w[2:]} + {index}]'
        elif w == 'ctr_swz':
            i, j = self.index(), self.index()
            e = f'info.{"vswz" if self.vertex else "pswz"}[{i}][{j}]'
        elif w == 'ctr_tscale':
            self.index(), self.index()
            return '1.0'
        elif w == 'ctr_scale':
            self.take('.')
            self.next()
            return '1.0'
        elif re.fullmatch(r't\d+', w):
            self.take('.')
            method = self.next()
            if method not in METHODS:
                raise ValueError(method)
            sampler = ''
            if method != 'Load':
                self.take('(')
                sampler = self.next()[2:]
                self.t[self.at] = '('  # the comma after the sampler: the rest is the argument list
            args = self.arguments()
            self.ops.add((method, int(w[1:]), int(sampler or 0)))
            e = f'{w}_{sampler or "x"}_{method}({", ".join(args)})'
        elif self.t[self.at] == '(':
            if re.fullmatch(r'cbload\d+', w):
                a = self.arguments()[0]
                return f'consts[b_{w[6:]} + (({a}) >> 2u)][({a}) & 3u]'
            if re.fullmatch(r'texinfo\d+', w):
                self.ops.add(('Info', int(w[7:]), 0))
                e = f'{"t" + w[7:]}_x_Info({", ".join(self.arguments())})'
            elif re.fullmatch(r'texoff\d', w):
                self.take('(')
                t = self.next()
                self.t[self.at] = '('
                self.ops.add(('Offset', int(t[1:]), 0))
                e = f'{t}_x_Offset({", ".join(self.arguments())})'
            else:
                if w not in CALLS:
                    raise ValueError(f'function {w}')
                args = self.arguments()
                if w == 'ctr_in' and args[0].startswith('bitcast<vec4f>('):
                    args[0] = re.sub(r'^bitcast<vec4f>\((\w+)\)', r'\1', args[0])
                if w in ('asfloat', 'asuint'):
                    back = 'U(' if w == 'asfloat' else 'F('
                    if args[0].startswith(back) and self.closed(args[0], 1):
                        return args[0][2:-1]
                e = f'{CALLS[w]}({", ".join(args)})'
        else:
            e = w + '_' if w in ('ex',) else w
        while self.t[self.at] in ('.', '['):
            if self.next() == '.':
                e += '.' + self.next()
            else:
                e += f'[{self.expr()}]'
                self.take(']')
        return e

    @staticmethod
    def closed(s, at):
        """the parenthesis at `at` closes at the end"""
        depth = 0
        for k in range(at, len(s)):
            depth += (s[k] == '(') - (s[k] == ')')
            if not depth:
                return k == len(s) - 1
        return False

    def index(self):
        self.take('[')
        e = self.expr()
        self.take(']')
        return e

    # statements ------------------------------------------------------------------
    def block(self):
        """after a '{', up to its '}'"""
        while self.t[self.at] != '}':
            self.statement()
        self.at += 1

    def braced(self):
        self.out.append('{')
        if self.t[self.at] == '{':
            self.at += 1
            self.block()
        else:
            self.statement()
        self.out.append('}')

    def statement(self):
        w = self.t[self.at]
        emit = self.out.append
        if w == '{':
            self.braced()
        elif w == ';':
            self.at += 1
        elif w == '[':  # [loop]
            self.at += 3
            self.take('for')
            self.take('(')
            self.take('uint')
            v = self.next()
            self.take('=')
            a = self.expr()
            self.take(';')
            c = self.expr()
            self.take(';')
            self.at += 2
            self.take(')')
            emit(f'for (var {v}: u32 = {a}; {c}; {v}++)')
            self.braced()
        elif w == 'if':
            self.at += 1
            self.take('(')
            c = self.expr()
            self.take(')')
            emit(f'if ({c})')
            self.braced()
            if self.t[self.at] == 'else':
                self.at += 1
                emit('else')
                self.braced()
        elif w == 'EMIT':
            self.at += 1
            emit('if (emitted == wanted) { return copyvs(); } emitted++;')
        elif w in ('break', 'continue', 'discard'):
            self.at += 1
            self.take(';')
            emit(w + ';')
        elif w == 'return':
            self.at += 1
            self.take('o')
            self.take(';')
            emit('return o;')
        elif w in TYPES or w in ('VSOut', 'PSOut', 'ESOut'):
            self.at += 1
            while True:
                name = self.next()
                self.take('=')
                if w in TYPES:
                    value = self.expr()
                    if value == '0' and w == 'uint':
                        value = '0u'
                    emit(f'var {name}{"_" if name == "ex" else ""}: {TYPES[w]} = {value};')
                else:
                    self.at += 4  # (VSOut)0
                    emit(f'var o: {w};')
                if self.next() == ';':
                    break
        else:
            target = self.postfix()
            self.take('=')
            value = self.expr()
            self.take(';')
            if target != value:
                emit(f'{target} = {value};')


def convert(text, vertex):
    """-> (WGSL without the head, what the page needs to know)"""
    head, body = text[:text.index(' main(')], text[text.index(' main('):]
    body = body[body.index('{') + 1:body.rindex('}')]
    body = re.sub(r'//.*', '', body)
    b = Body(body, vertex)
    while b.t[b.at]:
        b.statement()
    cbs = sorted(int(n) for n in re.findall(r'cbuffer CB(\d+) ', head))
    textures = {int(n): {'Texture2D': '2d', 'TextureCube': 'cube', 'Texture2DArray': '2d-array'}[t]
                for t, n in re.findall(r'^(Texture\w+)<float4> t(\d+) ', head, re.M)}
    samplers = {int(n): t == 'SamplerComparisonState' for t, n in re.findall(r'^(Sampler\w+) sm(\d+) ', head, re.M)}
    code = [PRELUDE, VERTEX if vertex else PIXEL]
    entry = [f'  let b_{n} = info.{"vb" if vertex else "pb"}[{n >> 2}][{n & 3}];' for n in cbs]
    info = {'textures': textures, 'samplers': samplers, 'cbs': cbs, 'ops': sorted(b.ops)}
    if vertex:
        inputs = [int(n) for n in re.findall(r'float4 a\d+ : ATTRIB(\d+);', head)]
        info['inputs'] = inputs
        args = ', '.join([f'@location({k}) r_a{n}: IN{n}' for k, n in enumerate(inputs)] +
                         ['@builtin(vertex_index) i_vid: u32', '@builtin(instance_index) i_iid: u32'])
        entry = [f'  let i_a{n} = bitcast<vec4u>(r_a{n});' for n in inputs] + entry
        code.append(f'@vertex fn vs({args}) -> VSOut {{')
    else:
        modes = {}
        for q, n in re.findall(r'^\s*(nointerpolation |noperspective )?float4 a\d+ : VARYING(\d+);', head, re.M):
            modes[int(n)] = {'': 'perspective', 'nointerpolation ': 'flat', 'noperspective ': 'linear'}[q]
        info['modes'] = modes
        outputs = [int(n) for n in re.findall(r'SV_Target(\d+);', head)]
        depth = 'SV_Depth;' in head
        written = [n for n in outputs if f'o.c{n}' in body]
        info['outputs'], info['depth'] = written, depth
        fields = [f'@location({n}) c{n}: vec4f' for n in outputs] + (['@builtin(frag_depth) depth: f32'] if depth else [])
        code.append(f'struct PSOut {{ {", ".join(fields)} }}')
        entry = [f'  let i_{x} = IN.{x};' for x in ('pos', 'ff', *(f'a{n}' for n in modes)) if f'i_{x}' in ' '.join(b.out)] + entry
        code.append('@fragment fn ps(IN: Varyings) -> PSOut {')
    code += entry + b.out
    if b.out[-1] != 'return o;':
        code.append('return o;')
    code.append('}')
    return '\n'.join(code), info


def statements(text, vertex=True):
    b = Body(re.sub(r'//.*', '', text), vertex)
    while b.t[b.at]:
        b.statement()
    if b.ops:
        raise ValueError('a texture in a geometry pair')
    return b.out


def convert_es(text):
    """the vertex half of a geometry pair -> fn es(vertex) -> ESOut; the page writes in_N(vertex), its inputs"""
    head, body = text[:text.index(' main(')], text[text.index(' main('):]
    inputs = [int(n) for n in re.findall(r'float4 a\d+ : ATTRIB(\d+);', head)]
    code = [PRELUDE, VERTEX, 'struct ESOut { e: array<vec4f, 8> }', 'fn es(i_vid: u32, i_iid: u32) -> ESOut {',
            *(f'  let i_a{n} = in_{n}(i_vid);' for n in inputs), '  let b_0 = info.vb[0][0];',
            *statements(body[body.index('{') + 1:body.rindex('}')]), '}']
    return '\n'.join(code), {'textures': {}, 'samplers': {}, 'cbs': [0], 'ops': [], 'inputs': inputs}


def convert_gs(text):
    """the geometry half -> fn gs(wanted) -> VSOut: the corner it emits after `wanted` others. All its strips are single
    triangles, so corners in threes are a triangle list"""
    copy, main_ = text[text.index('VSOut copyvs('):text.index('[maxvertexcount')], text[text.index('[maxvertexcount'):]
    emit, cut = '{ gsv = copyvs(gso); stream.Append(gsv); }', 'stream.RestartStrip();'
    order = re.findall(re.escape(emit) + '|' + re.escape(cut), main_)
    missing = len(order) % 4  # nothing restarts the strip after the last triangle of some
    if [x == cut for x in order] != [k % 4 == 3 for k in range(len(order))] or missing not in (0, 3):
        raise ValueError('strips that are not triangles')
    most = 24 if '[loop]' in main_ else order.count(emit)  # 24: the room the console's own program has
    body = main_[main_.index('{') + 1:main_.rindex('}')].replace(emit, 'EMIT').replace(cut, '')
    body = re.sub(r'uint gso\[64\] = \{.*?\};|VSOut gsv = \(VSOut\)0;', '', body)
    code = ['var<private> gso: array<u32, 64>;', 'var<private> corners: array<ESOut, 3>;',
            'fn copyvs() -> VSOut {', *statements(copy[copy.index('{') + 1:copy.rindex('}')]), '}',
            'fn gs(wanted: u32, pid: u32) -> VSOut {', '  let b_0 = info.vswz[4].z; var emitted = 0u;', *statements(body), '  return VSOut();', '}']
    return '\n'.join(code), {'textures': {}, 'samplers': {}, 'cbs': [0], 'ops': [], 'corners': most}


def work(job):
    folder, name, kind = job
    try:
        text = (Path(folder)/(name + '.hlsl')).read_text()
        return (name, kind, *(convert_es(text) if kind == 'es' else convert_gs(text) if kind == 'gs' else convert(text, kind == 'vs')), None)
    except (ValueError, IndexError, KeyError) as e:
        return name, kind, '', {}, f'{type(e).__name__} {e}'


def main(argv):
    out = Path(argv[0])
    kinds = {e['name']: e['kind'] for e in json.loads((out/'gcn/index.json').read_text())}
    names = sorted(p.stem for p in (out/'hlsl').glob('*.hlsl'))
    hashes = {line.split()[2]: line.split()[1] for line in (out/'hlsl/shaders.idx').read_text().splitlines() if line.startswith('S ')}
    jobs = [(str(out/'hlsl'), n, kinds[n]) for n in names if kinds[n] in ('vs', 'ps', 'es', 'gs')]
    with Pool() as pool:
        done = pool.map(work, jobs, chunksize=32)
    problems = Counter(d[4][:100] for d in done if d[4])
    index, data, at = [], [], 0
    for name, kind, code, info, bad in done:
        if bad:
            continue
        blob = code.encode()
        index.append({'name': name, 'kind': kind, 'hash': hashes[name], 'at': at, 'size': len(blob), **info})
        data.append(blob)
        at += len(blob)
    head = json.dumps(index, separators=(',', ':')).encode()
    head += b' ' * (-len(head) % 8)
    with open(out/'shaders.pack', 'wb') as f:
        f.write(struct.pack('<4sI', b'WGSL', len(head)) + head)
        for blob in data:
            f.write(blob)
    # for the runtime: what to copy at each draw (gfx.h)
    rows = []
    for e in index:
        mask = lambda xs: sum(1 << n for n in xs)
        rows.append((int(e['hash'], 16), mask(e['textures']), mask(e['samplers']), mask(e['cbs']), ('ps', 'vs', 'es', 'gs').index(e['kind']), e['inputs'] if 'inputs' in e else []))
    order = sorted(range(len(rows)), key=lambda k: rows[k][0])
    text = f'#define NSHADERS {len(rows)}\nstatic const struct {{ uint64_t hash; uint32_t textures,samplers,constants; uint16_t index; uint8_t vertex,ninputs,inputs[16]; }} shaders[]={{\n'
    for k in order:
        h, t, s, c, v, i = rows[k]
        text += f'{{UINT64_C({h:#x}),{t:#x},{s:#x},{c:#x},{k},{int(v)},{len(i)},{{{",".join(map(str, i)) or 0}}}}},\n'
    (out/'shader_table.h').write_text(text + '};\n', newline='\n')
    print(f'{len(index)} of {len(jobs)} shaders in WGSL, {at / 1e6:.0f} MB')
    for p, n in problems.most_common(12):
        print(f'  {n} x {p}')
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
