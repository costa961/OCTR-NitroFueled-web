// The game's programs in WGSL (web/shaders/wgsl.py's shaders.pack), and the head each one gets for a draw.
export function readPack(buffer) {
  const v = new DataView(buffer), size = v.getUint32(4, true)
  if (v.getUint32(0, true) !== 0x4c534757) throw new Error('not a shader pack')
  const list = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)))
  const text = new TextDecoder()
  return list.map((e) => ({ ...e, code: () => text.decode(new Uint8Array(buffer, 8 + size + e.at, e.size)) }))
}
const VARYINGS = [15, 16, 17, 18, 19, 20, 21, 22, 23, 24]
const INTERPOLATE = { perspective: '', flat: '@interpolate(flat, first) ', linear: '@interpolate(linear) ' }
const varyings = (modes) => VARYINGS.map((n) => `@location(${n - 15}) ${INTERPOLATE[modes?.[n] ?? 'perspective']}a${n}: vec4f`).join(', ')

const TYPE = { '2d': 'texture_2d<f32>', '2d-array': 'texture_2d_array<f32>', cube: 'texture_cube<f32>', depth: 'texture_depth_2d' }
// one function per use of a texture. kind: what the slot holds at this draw; declared: what the program thinks
function use([method, slot, sampler], declared, kind) {
  const t = `t${slot}`, s = `s${sampler}`, name = `${t}_${method === 'Load' || method === 'Info' || method === 'Offset' ? 'x' : sampler}_${method}`
  const c = declared === '2d' ? 'vec2f' : 'vec3f', depth = kind === 'depth', array = kind === '2d-array'
  // a depth surface or a plain texture may also stand in a slot declared as an array: its only layer
  const at = declared === '2d-array' ? (array ? 'c.xy, i32(round(c.z))' : 'c.xy') : 'c'
  const wide = (e) => (depth ? `vec4f(${e}, 0.0, 0.0, 1.0)` : e)
  switch (method) {
    case 'Sample': return `fn ${name}(c: ${c}) -> vec4f { return ${wide(`textureSample(${t}, ${s}, ${at})`)}; }`
    case 'SampleLevel': return `fn ${name}(c: ${c}, l: f32) -> vec4f { return ${wide(`textureSampleLevel(${t}, ${s}, ${at}, ${depth ? 'i32(l)' : 'l'})`)}; }`
    case 'SampleGrad': return `fn ${name}(c: ${c}, x: ${c}, y: ${c}) -> vec4f { return ${depth ? wide(`textureSampleLevel(${t}, ${s}, ${at}, 0)`) : `textureSampleGrad(${t}, ${s}, ${at}, x${array ? '.xy' : ''}, y${array ? '.xy' : ''})`}; }`
    case 'GatherCmpRed': return `fn ${name}(c: ${c}, r: f32) -> vec4f { return textureGatherCompare(${t}, ${s}, ${at}, r); }`
    case 'Load': return `fn ${name}(c: vec3i) -> vec4f { return ${wide(`textureLoad(${t}, c.xy, ${array ? '0, ' : ''}c.z)`)}; }`
    case 'Info': return `fn ${name}(l: i32) -> vec4f { let d = textureDimensions(${t}, l); return vec4f(F(d.x), F(d.y), F(${kind === 'cube' ? '6u' : array ? `textureNumLayers(${t})` : '1u'}), F(textureNumLevels(${t}))); }`
    case 'Offset': return `fn ${name}(o: u32) -> ${c} { let d = vec2f(textureDimensions(${t})); let p = vec2f(f32(i32(o << 26u) >> 26u), f32(i32(o << 18u) >> 26u)) / d; return ${c === 'vec2f' ? 'p' : 'vec3f(p, 0.0)'}; }`
    case 'CalculateLevelOfDetail': case 'CalculateLevelOfDetailUnclamped': {
      const clamp = method.endsWith('Unclamped') ? 'l' : `clamp(l, 0.0, f32(textureNumLevels(${t}) - 1u))`
      return `fn ${name}(c: ${c}) -> f32 { let d = vec2f(textureDimensions(${t})); let x = dpdx(c.xy) * d; let y = dpdy(c.xy) * d; let l = 0.5 * log2(max(dot(x, x), dot(y, y))); return ${clamp}; }`
    }
  }
  throw new Error(method)
}
// ---- a geometry pair as one vertex program (see web/shaders/wgsl.py) ----
// Its inputs are read by hand: info.vswz[k / 2] holds where stream k starts (bytes) and its stride, for k < 8;
// info.vswz[4] the indices' start, their size and the geometry half's constants
const lanes = (n, f, rest = '0u') => `vec4u(${[0, 1, 2, 3].map((i) => (i < n ? f(i) : i === 3 ? rest : '0u')).join(', ')})`
function fetch(format, s) { // -> an expression on `b`, the bytes' address: four lanes as the console's own fetch leaves them
  const m = /^(float|uint|sint|unorm|snorm)(8|16|32)(?:x(\d))?$/.exec(format), one = '0x3f800000u'
  if (format === 'unorm10-10-10-2') return `bitcast<vec4u>(vec4f(vec3f((vec3u(w${s}(b)) >> vec3u(0u, 10u, 20u)) & vec3u(1023u)) / 1023.0, f32(w${s}(b) >> 30u) / 3.0))`
  const [, type, bits, count] = m, n = +(count ?? 1), whole = type === 'uint' || type === 'sint', rest = whole ? '1u' : one
  if (bits === '32') return lanes(n, (i) => `w${s}(b + ${4 * i}u)`, rest)
  const size = +bits / 8, raw = (i) => `((w${s}(b + ${i * size}u) >> (((b + ${i * size}u) & 3u) * 8u)) & ${bits === '8' ? '0xffu' : '0xffffu'})`
  const signed = (i) => `(bitcast<i32>(${raw(i)} << ${32 - bits}u) >> ${32 - bits}u)`, top = 2 ** (bits - 1) - 1
  return lanes(n, (i) => ({ uint: raw(i), sint: `bitcast<u32>(${signed(i)})`, unorm: `U(f32(${raw(i)}) / ${2 ** bits - 1}.0)`, snorm: `U(max(-1.0, f32(${signed(i)}) / ${top}.0))`, float: `U(unpack2x16float(${raw(i)}).x)` })[type], rest)
}
/** inputs: for each of es.inputs { stream, format, offset }, stream -1: nothing feeds it; indexed: has an index buffer */
export function expanded(es, gs, { modes, inputs, streams, indexed }) {
  const head = [`struct VSOut { @builtin(position) pos: vec4f, ${varyings(modes)} }`]
  for (let s = 0; s < streams; ++s) head.push(`@group(1) @binding(${s}) var<storage, read> stream${s}: array<u32>;`, `fn w${s}(b: u32) -> u32 { return stream${s}[b >> 2u]; }`)
  if (indexed) head.push('@group(1) @binding(8) var<storage, read> indices: array<u32>;')
  es.inputs.forEach((n, k) => { const { stream: s, format, offset } = inputs[k]; head.push(`fn in_${n}(v: u32) -> vec4u { ${s < 0 ? `return bitcast<vec4u>(vec4f(${offset ? '1.0' : '0.0, 0.0, 0.0, 1.0'}));` : `let b = info.vswz[${s >> 1}][${s % 2 * 2}] + v * info.vswz[${s >> 1}][${s % 2 * 2 + 1}] + ${offset}u; return ${fetch(format, s)};`} }`) })
  head.push(`fn corner(n: u32) -> u32 { ${indexed ? 'let b = info.vswz[4].x + n * info.vswz[4].y; let w = indices[b >> 2u]; return select(w, (w >> ((b & 2u) * 8u)) & 0xffffu, info.vswz[4].y == 2u);' : 'return n;'} }`,
    `@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut { let t = i / ${gs.corners}u; for (var k = 0u; k < 3u; k++) { corners[k] = es(corner(t * 3u + k), 0u); } return gs(i % ${gs.corners}u, t); }`)
  const code = es.code(), at = code.indexOf('\n') + 1
  return code.slice(0, at) + head.join('\n') + '\n' + code.slice(at) + '\n' + gs.code()
}
// what a slot can hold: a comparison needs depth
export const compares = (e, slot) => e.ops.some(([m, t]) => m === 'GatherCmpRed' && t === slot)
const PLAIN = 'Rt_e0a8516c3b36cb92_vs' // plain letters over the menus: the names of a cup's tracks
export const isText = (name) => name.startsWith('GuiText') || name === PLAIN
export const isPanel = (name) => name.startsWith('Gui') || name === PLAIN
/** what the menus and the race's panels are drawn with, in a picture that is not 16:9: as large as in a 16:9 one, in its middle;
 *  what is large and reaches the edge of the picture (backgrounds, fades: gpu.mjs, reaches) still does, but letters. back: a plane of the scene whose corners were
 *  out of a 16:9 picture covers a wider one too */
function panels(e, [x, y], back, each) {
  // two pictures side by side, one for each player (halves.mjs): how much and where to, by the draw
  if (each) return 'fn panel(p: vec4f) -> vec4f { return vec4f(p.x * bitcast<f32>(info.vswz[7].y) + p.w * bitcast<f32>(info.vswz[7].z), p.yzw); }'
  const by = `vec2f(${x.toFixed(6)}, ${y.toFixed(6)})`, slanted = 'if (abs(p.y) >= 0.998 * p.w && abs(p.x) >= 0.8 * p.w) { q.x = sign(p.x) * max(abs(p.x), p.w); }'
  if (back) return `fn panel(p: vec4f) -> vec4f { let out = abs(p.xy) >= vec2f(0.99 * p.w) * ${by}; return vec4f(select(p.xy, p.xy / ${by} * 1.02, all(out)), p.zw); }`
  if (isText(e.name)) return `fn panel(p: vec4f) -> vec4f { return vec4f(p.xy * ${by} * vec2f(select(1.0, ${y.toFixed(6)}, info.vswz[7].w == 1u), 1.0), p.zw); }`
  return `fn panel(p: vec4f) -> vec4f { if (info.vswz[7].x == 0u) { return vec4f(p.xy * ${by}, p.zw); } var q = select(p.xy * ${by}, p.xy, abs(p.xy) >= vec2f(0.998 * p.w)); ${x < 1 ? slanted : ''} return vec4f(q, p.zw); }`
}
/** view: settings.mjs, shaped(); kinds: slot -> key of TYPE; modes: the pixel program's varyings; inputs: semantic -> 'f' or 'u' or 'i' */
export function program(e, { kinds = {}, modes, inputs = {}, view, back, each } = {}) {
  const vertex = e.kind === 'vs', group = vertex ? 1 : 2, head = []
  for (const [slot, declared] of Object.entries(e.textures)) head.push(`@group(${group}) @binding(${slot}) var t${slot}: ${TYPE[kinds[slot] ?? (compares(e, +slot) ? 'depth' : declared)]};`)
  for (const [slot, compare] of Object.entries(e.samplers)) head.push(`@group(${group}) @binding(${64 + +slot}) var s${slot}: sampler${compare ? '_comparison' : ''};`)
  for (const op of e.ops) head.push(use(op, e.textures[op[1]], kinds[op[1]] ?? (compares(e, op[1]) ? 'depth' : e.textures[op[1]])))
  if (vertex) {
    head.push(`struct VSOut { @builtin(position) pos: vec4f, ${varyings(modes)} }`)
    for (const n of e.inputs) head.push(`alias IN${n} = vec4<${{ f: 'f32', u: 'u32', i: 'i32' }[inputs[n] ?? 'f']}>;`)
  } else head.push(`struct Varyings { @builtin(position) pos: vec4f, @builtin(front_facing) ff: bool, ${varyings(e.modes)} }`)
  let code = e.code(); if (vertex && view && (back || isPanel(e.name))) { head.push(panels(e, view, back, each)); code = code.replace(/o\.pos = (.*);/, 'o.pos = panel($1);') }
  const at = code.indexOf('\n') + 1 // after the directive
  return code.slice(0, at) + head.join('\n') + '\n' + code.slice(at)
}
