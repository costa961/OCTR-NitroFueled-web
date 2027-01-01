// The renderer: empties the queue of draws (web/recomp/gfx.h) with WebGPU. It follows the native port's Direct3D 11
// engine (gpu/shim/d3d11/renderer.cpp and texture.cpp, FrankHUN88453's port, MIT): surfaces are known by the console's
// address, textures by their descriptor, and what the program rewrites in memory is noticed by looking at samples of it.
import { split, letters } from './halves.mjs'
import { clock } from './clock.mjs'
import { readPack, program, expanded, compares, isPanel, isText } from './shaders.mjs'

const DRAW = 1, CLEAR = 2, COPY = 3, FLIP = 4
const CB_BYTES = 64 << 20, INFO_BYTES = 8 << 20, VB_BYTES = 48 << 20, IB_BYTES = 16 << 20, INFO = 512
const COMPARE = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always']

/* ---- formats: the console's data and number formats -> WebGPU ---- */
const BLOCK = { 35: 'bc1-rgba-unorm', 36: 'bc2-rgba-unorm', 37: 'bc3-rgba-unorm', 38: 'bc4-r-unorm', 39: 'bc5-rg-unorm', 40: 'bc6h-rgb-ufloat', 41: 'bc7-rgba-unorm' }
function textureFormat(d, n) {
  const snorm = n === 1, uint = n === 4, float = n === 7, srgb = n === 9
  switch (d) {
    case 1: return snorm ? 'r8snorm' : 'r8unorm'
    case 2: return float ? 'r16float' : 'r16unorm'
    case 3: return snorm ? 'rg8snorm' : 'rg8unorm'
    case 4: return float ? 'r32float' : null
    case 5: return float ? 'rg16float' : snorm ? 'rg16snorm' : 'rg16unorm'
    case 6: case 7: return 'rg11b10ufloat'
    case 8: case 9: return 'rgb10a2unorm'
    case 10: return uint ? null : snorm ? 'rgba8snorm' : srgb ? 'rgba8unorm-srgb' : 'rgba8unorm'
    case 11: return float ? 'rg32float' : null
    case 12: return float ? 'rgba16float' : snorm ? 'rgba16snorm' : uint ? null : 'rgba16unorm'
    case 14: return float ? 'rgba32float' : null
    case 16: return 'b5g6r5' // the last three are expanded to rgba8unorm
    case 17: case 18: return 'b5g5r5a1'
    case 19: return 'b4g4r4a4'
    case 35: case 36: case 37: case 41: return BLOCK[d] + (srgb ? '-srgb' : '')
    case 38: case 39: return snorm ? BLOCK[d].replace('unorm', 'snorm') : BLOCK[d]
    case 40: return snorm ? 'bc6h-rgb-float' : BLOCK[d]
  }
  return null
}
const PACKED = { b5g6r5: 1, b5g5r5a1: 1, b4g4r4a4: 1 }
const elementBytes = (d) => ({ 1: 1, 2: 2, 3: 2, 11: 8, 12: 8, 14: 16, 16: 2, 17: 2, 18: 2, 19: 2, 35: 8, 38: 8, 36: 16, 37: 16, 39: 16, 40: 16, 41: 16 }[d] ?? 4)
const isBlock = (d) => d >= 35
const colorFormat = (info) => { const n = info >> 8 & 7; const f = textureFormat(info >> 2 & 31, n === 6 ? 9 : n); return f in PACKED ? 'rgba8unorm' : f }
const plainNames = new Map(), untyped = (f) => { let n = plainNames.get(f); if (n === undefined) plainNames.set(f, (n = f.replace('-srgb', ''))); return n }
const formatNumbers = new Map(), formatNumber = (f) => { let n = formatNumbers.get(f); if (n === undefined) formatNumbers.set(f, (n = formatNumbers.size + 1)); return n }
function vertexFormat(f) { // [WebGPU format, 'f' | 'u' | 'i', how the shader converts it, bytes]
  const d = f & 255, c = f >> 8 & 15, u = c === 2 || c === 4, i = c === 3 || c === 5, s = c === 1 || c === 6
  const conversion = c === 2 ? 1 : c === 3 ? 2 : 0, kind = u ? 'u' : i ? 'i' : 'f'
  const wide = (n) => [c === 7 ? 'float32' + n : u ? 'uint32' + n : i ? 'sint32' + n : null, kind, conversion]
  const small = (bits, n) => [(c === 7 ? 'float' : u ? 'uint' : i ? 'sint' : s ? 'snorm' : 'unorm') + bits + n, kind, conversion]
  switch (d) {
    case 4: return [...wide(''), 4]
    case 11: return [...wide('x2'), 8]
    case 13: return [...wide('x3'), 12]
    case 14: return [...wide('x4'), 16]
    case 2: return [...small(16, ''), 2]
    case 5: return [...small(16, 'x2'), 4]
    case 12: return [...small(16, 'x4'), 8]
    case 1: return [...small(8, ''), 1]
    case 3: return [...small(8, 'x2'), 2]
    case 10: return [...small(8, 'x4'), 4]
    case 8: case 9: return u ? [null] : ['unorm10-10-10-2', 'f', 0, 4]
  }
  return [null]
}
const BLEND = ['zero', 'one', 'src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst-alpha', 'one-minus-dst-alpha', 'dst', 'one-minus-dst',
  'src-alpha-saturated', 'one', 'one', 'constant', 'one-minus-constant', 'src1', 'one-minus-src1', 'src1-alpha', 'one-minus-src1-alpha', 'constant', 'one-minus-constant']
const BLEND_OP = ['add', 'subtract', 'min', 'max', 'reverse-subtract']
const STENCIL = ['keep', 'zero', 'replace', 'replace', 'replace', 'increment-clamp', 'decrement-clamp', 'invert', 'increment-wrap', 'decrement-wrap']

const descriptor = (w, at) => { // the console's texture descriptor (T#)
  const a = w[at], b = w[at + 1], c = w[at + 2], d = w[at + 3], e = w[at + 4], f = w[at + 5]
  return { base: a * 256 + (b & 255) * 2 ** 40, dfmt: b >>> 20 & 63, nfmt: b >>> 26 & 15, width: (c & 0x3fff) + 1, height: (c >>> 14 & 0x3fff) + 1, order: d & 0xfff,
    first: d >>> 12 & 15, last: d >>> 16 & 15, tiling: d >>> 20 & 31, pow2: d >>> 25 & 1, type: d >>> 28, pitch: (e >>> 13 & 0x3fff) + 1, firstLayer: f & 0x1fff, lastLayer: f >>> 13 & 0x1fff }
}

const VIEWS = 0x20000000 + 0x2a7f420 // the engine's, of the European 1.21
const BLIT = `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var<uniform> area: vec4f;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i32(i & 1u) * 4 - 1), f32(i32(i >> 1u) * 4 - 1), 0.0, 1.0); }
@fragment fn copy(@builtin(position) p: vec4f) -> @location(0) vec4f { return textureLoad(t, vec2i(floor(p.xy) + area.xy), 0); }
fn seen(at: vec2f, size: vec2f) -> vec3f { // the picture, or the part that starts at area.x and is area.y of its width, at a pixel of one of another size: the mean of four places in what it covers
  let whole = vec2f(textureDimensions(t)); let s = whole * vec2f(select(area.y, 1.0, area.y == 0.0), 1.0) / size; let c = at * s + vec2f(area.x * whole.x, 0.0); let o = s * 0.25;
  return (textureLoad(t, vec2i(c - o), 0).rgb + textureLoad(t, vec2i(c + o), 0).rgb + textureLoad(t, vec2i(c + vec2f(o.x, -o.y)), 0).rgb + textureLoad(t, vec2i(c + vec2f(-o.x, o.y)), 0).rgb) * 0.25;
}
@fragment fn show(@builtin(position) p: vec4f) -> @location(0) vec4f { return vec4f(seen(p.xy, area.zw), 1.0); }
// as video frames keep it (I420, BT.709): the light of each pixel, then below it the two colors at half the size, one under the other
@fragment fn video(@builtin(position) p: vec4f) -> @location(0) vec4f {
  if (p.y < area.w) { return vec4f(dot(seen(p.xy, area.zw), vec3f(0.182586, 0.614231, 0.062007)) + 0.062745); }
  if (p.x >= area.z * 0.5) { return vec4f(0.0); }
  let second = p.y >= area.w * 1.5; let c = seen(vec2f(p.x, p.y - area.w * select(1.0, 1.5, second)), area.zw * 0.5);
  return vec4f(dot(c, select(vec3f(-0.100644, -0.338572, 0.439216), vec3f(0.439216, -0.398942, -0.040274), second)) + 0.501961);
}`

/** remembers what was found for some whole numbers, in front of a slower map: words[0..n) -> value; a newer entry may push out an older one.
 *  The numbers of all entries lie in one table, most at a time: a lookup at every draw should not wander through memory */
const words = new Int32Array(1024)
function memo(bits, most) {
  const row = most + 1, table = new Int32Array(row << bits), values = new Array(1 << bits).fill(undefined), mask = (1 << bits) - 1
  const place = (n) => { let h = n; for (let i = 0; i < n; ++i) h = Math.imul(h ^ words[i], 0x9e3779b1) ^ h >>> 15; return (h ^ h >>> 16) & mask }
  return {
    get(n) { if (n > most) return undefined; const k = place(n), at = k * row; if (table[at] !== n) return undefined; for (let i = 0; i < n; ++i) if (table[at + 1 + i] !== words[i]) return undefined; return values[k] },
    set(n, value) { if (n > most) return value; const k = place(n), at = k * row; table[at] = n; for (let i = 0; i < n; ++i) table[at + 1 + i] = words[i]; values[k] = value; return value },
    clear() { table.fill(0); values.fill(undefined) } }
}

/** memory: the program's; at: where gfx.h's queue is; tools: the module's detile_micro, macro_size, detile_macro and sample,
 *  and scratch(bytes), memory of the renderer's own; view, each: settings.mjs, shaped();
 *  coop: where coop.c tells how many play the adventure */
export async function renderer({ memory, at, pack, canvas, view, each, coop, tools, log = console.log, lost }) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('this browser has no WebGPU here')
  const { vendor, architecture, description } = adapter.info ?? {}; log(`graphics: ${[vendor, architecture, description].filter(Boolean).join(' ')}`)
  const wanted = ['texture-compression-bc', 'texture-compression-unaligned', 'depth32float-stencil8', 'float32-filterable', 'float32-blendable', 'rg11b10ufloat-renderable', 'texture-formats-tier1', 'dual-source-blending']
  for (const f of ['texture-compression-bc', 'depth32float-stencil8', 'texture-formats-tier1']) if (!adapter.features.has(f)) throw new Error(`this graphics card or browser has no ${f}`)
  const limits = {}
  for (const k of ['maxSampledTexturesPerShaderStage', 'maxStorageBufferBindingSize', 'maxBufferSize', 'maxVertexAttributes', 'maxColorAttachmentBytesPerSample', 'maxTextureDimension2D', 'maxVertexBufferArrayStride', 'maxStorageBuffersPerShaderStage']) limits[k] = adapter.limits[k]
  const device = await adapter.requestDevice({ requiredFeatures: wanted.filter((f) => adapter.features.has(f)), requiredLimits: limits })
  const complaints = new Map(), count = {}
  const tell = (key, text, most = 1) => { const n = (complaints.get(key) ?? 0) + 1; complaints.set(key, n); if (n <= most) log(`graphics: ${text ?? key}`) }
  device.lost.then((i) => { log(`graphics: the device was lost: ${i.message}`); lost?.() })
  device.addEventListener('uncapturederror', (e) => tell(e.error.message.slice(0, 80), e.error.message.slice(0, 700)))
  const programs = readPack(pack); programs.forEach((e, i) => { e.index = i })
  const queue = device.queue, context = canvas?.getContext('webgpu'), screenFormat = 'bgra8unorm'
  context?.configure({ device, format: screenFormat, alphaMode: 'opaque' })

  /* ---- the program's memory ---- */
  let u8 = new Uint8Array(memory.buffer), u32 = new Uint32Array(memory.buffer), f32 = new Float32Array(memory.buffer), i32 = new Int32Array(memory.buffer)
  const FILM = 'Rt_74033caa94e14117_vs' // what draws a film over the whole screen, and nothing else
  const LETTERS = /^VfxGradientRemap_(?!0f55897f)/, ONE = 0x3f800000, WHOLE = [-1, -1, 1, 1], halves = each && split(), relic = () => !!coop && u32[coop / 4 + 5] === 1
  /** how many players share the picture (the engine's own count: only the copy of the game with coop.c is asked) */
  const sharing = () => { const at = Number(new DataView(memory.buffer).getBigUint64(VIEWS, true)); return at ? u32[(at + 0x230) / 4] : 1 }
  const views = () => { if (u8.buffer !== memory.buffer) { u8 = new Uint8Array(memory.buffer); u32 = new Uint32Array(memory.buffer); f32 = new Float32Array(memory.buffer); i32 = new Int32Array(memory.buffer) } }
  const readable = (a, n) => a >= 65536 && a + n <= u8.length
  const S = at / 4, ring = Number(new BigUint64Array(memory.buffer, at + 16, 1)[0]) / 4, ringWords = u32[S + 6]

  /* ---- buffers filled again for every batch of draws ---- */
  const U = GPUBufferUsage
  const pool = (bytes, usage) => ({ gpu: device.createBuffer({ size: bytes, usage: usage | U.COPY_DST }), cpu: new Uint8Array(bytes), at: 0, bytes })
  const cb = pool(CB_BYTES, U.STORAGE), info = pool(INFO_BYTES, U.UNIFORM), vb = pool(VB_BYTES, U.VERTEX | U.STORAGE), ib = pool(IB_BYTES, U.INDEX | U.STORAGE), pools = [cb, info, vb, ib]
  const cb32 = new Uint32Array(cb.cpu.buffer), info32 = new Uint32Array(info.cpu.buffer), ib32 = new Uint32Array(ib.cpu.buffer)
  const room = (p, n, align) => { const a = Math.ceil(p.at / align) * align; return a + n <= p.bytes ? a : -1 }
  const nothing = device.createBuffer({ size: 64, usage: U.VERTEX | U.COPY_DST }) // inputs nothing feeds: zeros, and white at +16
  // the program's memory goes to the card as it is, where the browser takes shared memory; elsewhere a copy of it does
  const part = (() => { try { queue.writeBuffer(nothing, 0, u8.subarray(0, 4)); return (a, b) => u8.subarray(a, b) } catch { return (a, b) => u8.slice(a, b) } })()
  queue.writeBuffer(nothing, 0, new Float32Array([0, 0, 0, 1, 1, 1, 1, 1]))
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT
  const drawLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true, minBindingSize: INFO } }, { binding: 1, visibility: VF, buffer: { type: 'read-only-storage' } }] })
  const drawGroup = device.createBindGroup({ layout: drawLayout, entries: [{ binding: 0, resource: { buffer: info.gpu, size: INFO } }, { binding: 1, resource: { buffer: cb.gpu } }] })

  /* ---- the batch being recorded ---- */
  let encoder = null, pass = null, passKey = '', passTargets = null, frame = 0, filmed = -1, batch = 0, ids = 0, bound = null
  /** what the pass has been told so far: telling it the same again costs as much as the first time */
  const unbound = () => ({ pipeline: null, g1: null, g2: null, buffers: new Array(8).fill(null), offsets: new Array(8).fill(0), indices: null, format: '', at: 0, x: NaN, y: 0, w: 0, h: 0, near: 0, far: 0, left: -1, top: 0, wide: 0, high: 0, stencil: -1 })
  const viewport = (x, y, w, h, near, far) => { const b = bound; if (b.x === x && b.y === y && b.w === w && b.h === h && b.near === near && b.far === far) return; b.x = x; b.y = y; b.w = w; b.h = h; b.near = near; b.far = far; pass.setViewport(x, y, w, h, near, far) }
  const scissor = (x, y, w, h) => { const b = bound; if (b.left === x && b.top === y && b.wide === w && b.high === h) return; b.left = x; b.top = y; b.wide = w; b.high = h; pass.setScissorRect(x, y, w, h) }
  const indices = (buffer, format, at) => { const b = bound; if (b.indices === buffer && b.format === format && b.at === at) return; b.indices = buffer; b.format = format; b.at = at; pass.setIndexBuffer(buffer, format, at) }
  const stencil = (v) => { if (bound.stencil !== v) pass.setStencilReference((bound.stencil = v)) }
  const commands = () => (encoder ??= device.createCommandEncoder())
  const endPass = () => { pass?.end(); pass = null; passKey = '' }
  const doomed = [] // no longer wanted, but the batch may use them
  const flush = () => {
    endPass()
    for (const p of pools) { if (p.at) queue.writeBuffer(p.gpu, 0, p.cpu, 0, Math.ceil(p.at / 4) * 4); p.at = 0 }
    if (encoder) { queue.submit([encoder.finish()]); encoder = null }
    for (const x of doomed) x.destroy(); doomed.length = 0
    ++batch
  }

  /* ---- surfaces: what the program draws to ---- */
  const surfaces = new Map(), T = GPUTextureUsage; let recent = null, ahead = null // while looking ahead: the surfaces drawn to by then
  const makeSurface = (base, w, h, format, swap, what) => {
    let s = ahead?.get(base) ?? surfaces.get(base)
    if (ahead) { // only what it will be
      if (!s || s.w !== w || s.h !== h || s.format !== format) s = { id: 0, base, w, h, format, swap, depth: format.startsWith('depth'), drawn: false }
      ahead.set(base, s); return s
    }
    if (s && s.w === w && s.h === h && untyped(s.format) === untyped(format)) { if (s.format !== format) { s.format = format; s.target = s.texture.createView({ format }); recent = null } if (s.swap !== swap) { s.swap = swap; recent = null } return s }
    recent = null
    if (s) { endPass(); s.gone = true; const old = s.texture; device.queue.onSubmittedWorkDone().then(() => old.destroy()) ; flush() }
    const depth = format.startsWith('depth'), base2 = untyped(format)
    const texture = device.createTexture({ size: [w, h], format: base2, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING | T.COPY_SRC | T.COPY_DST, viewFormats: base2 === 'rgba8unorm' ? ['rgba8unorm-srgb'] : [] })
    s = { id: ++ids, base, w, h, format, swap, texture, depth, drawn: false, target: texture.createView({ format }), views: new Map() }
    surfaces.set(base, s)
    tell(`surface ${base}`, `${what} ${base.toString(16)} ${w}x${h} ${format}`)
    return s
  }
  const colorTarget = (w, k) => {
    const base = w[k] * 256, size = w[k + 1], format = colorFormat(w[k + 2]), wide = size & 0xffff, high = size >>> 16
    if (!base) return null
    if (!wide || !high || !format) { tell(`target ${format} ${w[k + 2].toString(16)}`, `target not usable: ${wide}x${high}, info ${w[k + 2].toString(16)}`); return null }
    return makeSurface(base, wide, high, format, w[k + 2] >>> 11 & 3, 'target')
  }
  const depthTarget = (w, k) => {
    const base = w[k] * 256, wide = w[k + 1] & 0xffff, high = w[k + 1] >>> 16
    if (!base || !wide || !high) return null
    const z16 = (w[k + 2] & 3) === 1 && !(w[k + 3] & 1)
    return makeSurface(base, wide, high, z16 ? 'depth16unorm' : 'depth32float-stencil8', 0, 'depth')
  }
  /** the targets of a draw, whose words are at q: mostly those of the draw before. recent: these, until a surface changes */
  const TARGETS = 28
  function targetsOf(q) {
    if (recent && !ahead) { const w = recent.words; let i = 0; while (i < TARGETS && w[i] === u32[q + i]) ++i; if (i === TARGETS) return recent }
    const depth = depthTarget(u32, q), colors = []; let width = depth?.w ?? 1e9, height = depth?.h ?? 1e9, same = true
    for (let i = 0; i < 8; ++i) { const s = colorTarget(u32, q + 4 + 3 * i); if (s) { colors[i] = s; if ((s.w !== width || s.h !== height) && width !== 1e9) same = false; width = Math.min(width, s.w); height = Math.min(height, s.h) } }
    const useDepth = same ? depth : null, set = new Set(colors); set.delete(undefined); if (useDepth) set.add(useDepth)
    const x = { words: u32.slice(q, q + TARGETS), depth, colors, width, height, same, useDepth, set, keys: ['', ''] }
    if (!ahead) recent = x
    return x
  }
  const surfaceView = (s, wanted, format) => {
    const f = s.depth ? undefined : format && untyped(format) === untyped(s.format) ? format : s.format, key = `${wanted} ${f}`
    let v = s.views.get(key)
    if (!v) s.views.set(key, (v = s.texture.createView({ format: f, aspect: s.depth ? 'depth-only' : 'all', dimension: wanted })))
    return v
  }

  /* ---- textures: read from the program's memory ---- */
  const textures = new Map()
  const plain = (kind, layers, format = 'rgba8unorm') => { const t = device.createTexture({ size: [1, 1, layers], format, usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT }); if (format === 'rgba8unorm') queue.writeTexture({ texture: t }, new Uint8Array(4 * layers).fill(128), { bytesPerRow: 4, rowsPerImage: 1 }, [1, 1, layers]); return { id: ++ids, kind, view: t.createView({ dimension: kind === 'depth' ? '2d' : kind }) } }
  const missing = { '2d': plain('2d', 1), '2d-array': plain('2d-array', 1), cube: plain('cube', 6), depth: plain('depth', 1, 'depth16unorm') }
  const empty = { '2d': plain('2d', 1, 'r8unorm'), '2d-array': plain('2d-array', 1, 'r8unorm'), cube: plain('cube', 6, 'r8unorm'), depth: missing.depth } // zeros: slots the engine has no place for
  const align = (v, a) => Math.ceil(v / a) * a, pow2 = (v) => 2 ** Math.ceil(Math.log2(v))
  function layout(t) { // where each level is; formulas as the native port's texture.cpp
    const format = textureFormat(t.dfmt, t.nfmt), block = isBlock(t.dfmt), bytes = elementBytes(t.dfmt), bw = block ? 4 : 1
    if (!format) return null
    const micro = t.tiling === 5 || t.tiling === 9 || t.tiling === 13, linear = t.tiling === 8, cube = t.type === 11, array = cube || t.type === 12 || t.type === 13
    const layers = cube ? 6 : array ? t.lastLayer - t.firstLayer + 1 : 1, levels = Math.min(t.last + 1, 16), width = block ? align(t.width, 4) : t.width, height = block ? align(t.height, 4) : t.height
    const stored = t.pow2 ? pow2(layers) : layers, mips = []; let offset = 0
    if (!micro && !linear && (levels > 1 || t.first || array)) return null
    for (let m = 0; m < levels; ++m) {
      const w = Math.max(1, width >> m), h = Math.max(1, height >> m)
      let pw = Math.ceil(Math.max(1, t.pitch >> m) / bw), ph = Math.ceil(Math.max(1, t.height >> m) / bw), row, rows = 0, size
      if (t.pow2) { pw = pow2(pw); ph = pow2(ph) }
      if (linear) { const a = Math.max(8, 64 / bytes), s = Math.max(64, 256 / bytes); row = align(pw, a); while ((row * ph) % s) row += a; size = row * ph * bytes }
      else if (micro) { rows = align(ph, 8); row = align(pw, 8); while ((row * rows * bytes) % 256) row += 8; size = row * rows * bytes }
      else { const o = tools.scratch(64); if (!tools.macro_size(t.tiling, pw, ph, bytes, BigInt(o))) return null; views(); row = u32[o / 4]; rows = u32[o / 4 + 1]; size = u32[o / 4 + 2] }
      mips.push({ w: Math.min(Math.ceil(w / bw), row), h: Math.ceil(h / bw), row, rows, size, offset }); offset += size * stored
    }
    return { format, block, bytes, bw, micro, linear, cube, array, layers, width, height, mips, total: offset }
  }
  function upload(t, l, texture, levels) {
    const start = performance.now()
    for (let m = 0; m < levels; ++m) for (let s = 0; s < l.layers; ++s) {
      const p = l.mips[m], from = t.base + p.offset + s * p.size, n = p.w * p.h * l.bytes
      let data, offset, row
      if (l.linear) { data = u8; offset = from; row = p.row * l.bytes } else {
        const o = tools.scratch(n)
        if (l.micro) tools.detile_micro(BigInt(from), BigInt(o), l.bytes, p.row, p.w, p.h)
        else tools.detile_macro(t.tiling, l.bytes, BigInt(from), p.size, p.row, p.rows, p.w, p.h, BigInt(o))
        views(); data = u8; offset = o; row = p.w * l.bytes
      }
      let bytes = l.format in PACKED ? u8.slice(offset, offset + row * (p.h - 1) + p.w * l.bytes) : part(offset, offset + row * (p.h - 1) + p.w * l.bytes)
      if (l.format in PACKED) { // to eight bits a channel
        const v = new Uint16Array(bytes.length % 2 ? bytes.slice(0, -1).buffer : bytes.buffer), out = new Uint8Array(p.w * p.h * 4), stride = row / 2
        for (let y = 0; y < p.h; ++y) for (let x = 0; x < p.w; ++x) {
          const c = v[y * stride + x], d = (y * p.w + x) * 4
          if (l.format === 'b5g6r5') { out[d + 2] = (c & 31) * 255 / 31; out[d + 1] = (c >> 5 & 63) * 255 / 63; out[d] = (c >> 11) * 255 / 31; out[d + 3] = 255 }
          else if (l.format === 'b5g5r5a1') { out[d + 2] = (c & 31) * 255 / 31; out[d + 1] = (c >> 5 & 31) * 255 / 31; out[d] = (c >> 10 & 31) * 255 / 31; out[d + 3] = c >> 15 ? 255 : 0 }
          else { out[d + 2] = (c & 15) * 17; out[d + 1] = (c >> 4 & 15) * 17; out[d] = (c >> 8 & 15) * 17; out[d + 3] = (c >> 12) * 17 }
        }
        bytes = out; row = p.w * 4
      }
      queue.writeTexture({ texture, mipLevel: m, origin: [0, 0, s] }, bytes, { bytesPerRow: row, rowsPerImage: p.h }, [Math.max(1, l.width >> m) + (l.block ? -(Math.max(1, l.width >> m)) + p.w * 4 : 0), l.block ? p.h * 4 : p.h, 1])
    }
    spent.textures += performance.now() - start; spent.bytes += l.total
  }
  const STRIDE = 61, BIG = 1 << 18 // big ones are looked at a part a frame: all of it within so many frames
  const hashes = (at, bytes) => { // taken before the copy: a change while copying is seen at the next look
    if (bytes <= BIG) return [tools.sample(BigInt(at), BigInt(bytes), 0, 1)]
    const o = tools.scratch(8 * STRIDE); tools.sample_all(BigInt(at), BigInt(bytes), STRIDE, BigInt(o)); views(); return [...new BigInt64Array(memory.buffer, o, STRIDE)]
  }
  const changed = (x, at, bytes) => {
    if (x.still > 120 && (frame + x.id & 3)) return false // still for two seconds: every fourth frame will do
    const phase = bytes > BIG ? frame % STRIDE : 0; const is = x.hashes[phase] !== tools.sample(BigInt(at), BigInt(bytes), phase, bytes > BIG ? STRIDE : 1); x.still = is ? 0 : (x.still ?? 0) + 1; return is }
  /** after an absence other things may be in that memory: all of it is looked at, not a part; what was still and is the same goes on being still */
  const ABSENT = 60, replaced = (x, at, bytes) => { const now = hashes(at, bytes), is = now.some((h, k) => h !== x.hashes[k]); if (is) x.still = 0; return is }
  let held = 0; const spent = { textures: 0, buffers: 0, pipelines: 0, program: 0, card: 0, bytes: 0 } // bytes on the card for the program; milliseconds since the last picture
  const textureMemo = memo(12, 6)
  function loadTexture(w, k) {
    for (let i = 0; i < 6; ++i) words[i] = w[k + i]
    let x = textureMemo.get(6), key
    if (!x) { key = `${w[k]} ${w[k + 1]} ${w[k + 2]} ${w[k + 3]} ${w[k + 4]} ${w[k + 5]}`; x = textures.get(key); if (x) textureMemo.set(6, x) }
    if (x) {
      const away = frame - x.used > ABSENT; x.used = frame
      if (x.texture && x.checked !== frame) {
        x.checked = frame
        if ((away ? replaced : changed)(x, x.base, x.l.total)) { const t = descriptor(w, k); x.hashes = hashes(t.base, x.l.total); flush(); upload(t, x.l, x.texture, x.levels); count.refreshed = (count.refreshed ?? 0) + 1 }
      }
      return x
    }
    const t = descriptor(w, k); x = { id: ++ids, base: t.base, used: frame, checked: frame, hashes: [], views: new Map() }; textures.set(key, x)
    const l = layout(t)
    if (!l || !readable(t.base, l.total)) { tell(`texture ${t.tiling} ${t.type} ${t.dfmt} ${t.nfmt}`, `texture not converted: tiling ${t.tiling} type ${t.type} format ${t.dfmt}/${t.nfmt} ${t.width}x${t.height} levels ${t.last + 1} at ${t.base.toString(16)}`); return x }
    const most = Math.floor(Math.log2(Math.max(l.width, l.height))) + 1, format = l.format in PACKED ? 'rgba8unorm' : l.format
    x.l = l; x.levels = Math.min(l.mips.length, most); x.format = format
    x.texture = device.createTexture({ size: [l.width, l.height, l.layers], format, mipLevelCount: x.levels, usage: T.TEXTURE_BINDING | T.COPY_DST | T.COPY_SRC })
    x.hashes = hashes(t.base, l.total); upload(t, l, x.texture, x.levels); held += l.total
    count.textures = (count.textures ?? 0) + 1
    return x
  }
  /** what a slot declared as `declared` binds for the descriptor at w[k]: { id, view, kind, order } */
  function resolve(w, k, declared, compare) {
    const s = surfaces.get(w[k] * 256 + (w[k + 1] & 255) * 2 ** 40)
    if (s && s.drawn) {
      const t = descriptor(w, k)
      if (declared === 'cube') return missing.cube
      if (compare && !s.depth) return missing.depth
      if (passTargets?.has(s) && !(s.depth && passTargets.readOnly)) return { reads: s }
      const kind = s.depth ? 'depth' : declared
      return { id: s.id, view: surfaceView(s, s.depth ? '2d' : declared, textureFormat(t.dfmt, t.nfmt)), kind, order: order(t, s.swap), surface: s }
    }
    if (compare) return missing.depth
    const x = loadTexture(w, k), ready = x.bound?.[declared]; if (ready) return ready
    const t = descriptor(w, k)
    if (!x.texture || (declared === 'cube' && !x.l.cube)) return missing[declared]
    // an array seen by a slot declared as plain: its first layer
    let v = x.views.get(declared)
    if (!v) x.views.set(declared, (v = x.texture.createView({ dimension: declared, baseMipLevel: Math.min(t.first, x.levels - 1), arrayLayerCount: declared === '2d' ? 1 : declared === 'cube' ? 6 : x.l.layers })))
    return ((x.bound ??= {})[declared] = { id: x.id, view: v, kind: declared, order: order(t, 0) })
  }
  const SWAP = [[0, 1, 2, 3], [2, 1, 0, 3], [3, 2, 1, 0], [3, 0, 1, 2]]
  function order(t, swap) { // the channels' order, which the program applies
    if ([1, 2, 3, 4, 5, 11].includes(t.dfmt)) swap = 0
    let code = 0
    for (let c = 0; c < 4; ++c) { const d = t.order >> 3 * c & 7; code |= (d === 0 ? 0 : d === 1 ? 1 : d >= 4 ? 2 + SWAP[swap][d - 4] : 2 + c) << 3 * c }
    return code === (2 | 3 << 3 | 4 << 6 | 5 << 9) ? 0 : code
  }

  /* ---- samplers ---- */
  const samplerMemo = memo(9, 4), samplers = new Map(), ADDRESS = ['repeat', 'mirror-repeat', 'clamp-to-edge', 'clamp-to-edge', 'clamp-to-edge', 'clamp-to-edge', 'clamp-to-edge', 'clamp-to-edge']
  function sampler(w, k, compare, nearest) {
    for (let i = 0; i < 3; ++i) words[i] = w[k + i]; words[3] = (compare ? 1 : 0) | (nearest ? 2 : 0)
    const known = samplerMemo.get(4); if (known) return known
    const key = `${w[k]} ${w[k + 1]} ${w[k + 2]} ${compare} ${nearest}`; let s = samplers.get(key)
    if (s) return samplerMemo.set(4, s)
    const mag = w[k + 2] >>> 20 & 3, min = w[k + 2] >>> 22 & 3, mip = w[k + 2] >>> 26 & 3, func = w[k] >>> 12 & 7, linear = (v) => (v & 1 ? 'linear' : 'nearest')
    const low = (w[k + 1] & 0xfff) / 256, high = mip === 0 ? low : (w[k + 1] >>> 12 & 0xfff) / 256
    const all = !nearest && (min & 1) && (mag & 1) && mip === 2, aniso = !compare && all && (mag >= 2 || min >= 2) ? 1 << Math.min(w[k] >>> 9 & 7, 4) : 1
    s = { id: ++ids, sampler: device.createSampler({ addressModeU: ADDRESS[w[k] & 7], addressModeV: ADDRESS[w[k] >>> 3 & 7], addressModeW: ADDRESS[w[k] >>> 6 & 7], magFilter: nearest ? 'nearest' : linear(mag), minFilter: nearest ? 'nearest' : linear(min),
      mipmapFilter: mip === 2 && !nearest ? 'linear' : 'nearest', lodMinClamp: low, lodMaxClamp: high >= 15.9 ? 32 : Math.max(low, high), maxAnisotropy: aniso, ...(compare && { compare: func ? COMPARE[func] : 'less-equal' }) }) }
    samplers.set(key, s); return s
  }

  /* ---- programs, layouts, pipelines ---- */
  const modules = new Map(), layouts = new Map(), pipelines = new Map(), groups = new Map()
  const module = (e, key, options) => { let m = modules.get(key); if (!m) { m = device.createShaderModule({ code: program(e, { ...options, view, each: !!each }), label: e.name }); modules.set(key, m) } return m }
  function groupLayout(e, kinds, stage) {
    const known = (e.layouts ??= { vs: {}, ps: {} })[stage], key = Object.entries(kinds).join(); let l = known[key]
    if (l) return l
    const depthWith = (slot) => e.ops.some(([m, t, s]) => s === +slot && kinds[t] === 'depth' && m !== 'Load' && m !== 'Info' && m !== 'Offset')
    const entries = [], visibility = stage === 'vs' ? GPUShaderStage.VERTEX : GPUShaderStage.FRAGMENT
    for (const slot of Object.keys(e.textures)) entries.push({ binding: +slot, visibility, texture: kinds[slot] === 'depth' ? { sampleType: 'depth' } : { sampleType: 'float', viewDimension: kinds[slot] } })
    for (const [slot, compare] of Object.entries(e.samplers)) entries.push({ binding: 64 + +slot, visibility, sampler: { type: compare ? 'comparison' : depthWith(slot) ? 'non-filtering' : 'filtering' } })
    l = { id: ++ids, layout: device.createBindGroupLayout({ entries, label: e.name }), near: Object.fromEntries(Object.keys(e.samplers).map((s) => [s, !e.samplers[s] && depthWith(s)])) }
    return (known[key] = l)
  }
  const emptyLayout = device.createBindGroupLayout({ entries: [] }), emptyGroup = device.createBindGroup({ layout: emptyLayout, entries: [] })
  function blendState(control) {
    if (!(control >>> 30 & 1)) return undefined
    const factor = (f) => BLEND[f] ?? 'one', alpha = (f) => factor(f).replace(/^(one-minus-)?(src|dst|src1)$/, '$1$2-alpha'), op = (f) => BLEND_OP[f] ?? 'add'
    const part = (s, o, d, f) => { const operation = op(o); return operation === 'min' || operation === 'max' ? { operation, srcFactor: 'one', dstFactor: 'one' } : { operation, srcFactor: f(s), dstFactor: f(d) } }
    const color = part(control & 31, control >>> 5 & 7, control >>> 8 & 31, factor)
    const separate = control >>> 29 & 1
    return { color, alpha: separate ? part(control >>> 16 & 31, control >>> 21 & 7, control >>> 24 & 31, alpha) : part(control & 31, control >>> 5 & 7, control >>> 8 & 31, alpha) }
  }
  function depthState(format, control, masks, ops) {
    const stencil = (control & 1) && format.endsWith('stencil8'), face = (o, f) => ({ failOp: STENCIL[o & 15] ?? 'keep', passOp: STENCIL[o >>> 4 & 15] ?? 'keep', depthFailOp: STENCIL[o >>> 8 & 15] ?? 'keep', compare: COMPARE[f & 7] })
    const front = face(ops, control >>> 8)
    return { format, depthWriteEnabled: !!(control >>> 1 & 1) && !!(control >>> 2 & 1), depthCompare: control >>> 1 & 1 ? COMPARE[control >>> 4 & 7] : 'always',
      ...(stencil && { stencilFront: front, stencilBack: control >>> 7 & 1 ? face(ops >>> 12, control >>> 20) : front, stencilReadMask: masks >>> 8 & 255, stencilWriteMask: masks >>> 16 & 255 }) }
  }

  const byName = new Map(programs.map((e) => [e.name, e])), fresh = []
  class Later { constructor(ready) { this.ready = ready } }
  function expansion({ gs, options, bindings }, vs) { // a geometry pair's program and what it reads
    const key = `expand ${bindings}`; let layout = layouts.get(key)
    if (!layout) layouts.set(key, (layout = { id: ++ids, layout: device.createBindGroupLayout({ entries: bindings.map((binding) => ({ binding, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } })) }) }))
    const code = `${vs.name} ${gs} ${JSON.stringify(options)}`; let module = modules.get(code)
    if (!module) modules.set(code, (module = device.createShaderModule({ code: expanded(vs, byName.get(gs), options), label: `${vs.name} ${gs}` })))
    return { layout, module }
  }
  function describe(d) {
    const vs = byName.get(d.vs), ps = d.ps ? byName.get(d.ps) : null, x = d.expand && expansion(d.expand, vs)
    const vl = x?.layout ?? groupLayout(vs, d.vk, 'vs'), pl = ps ? groupLayout(ps, d.pk, 'ps') : null
    const targets = d.colors.map((format, i) => (format ? { format, writeMask: ps?.outputs.includes(i) ? d.mask >>> 4 * i & 15 : 0, ...(!/32(float|uint)$/.test(format) || device.features.has('float32-blendable') ? { blend: blendState(d.blend) } : {}) } : null))
    let slope = 0, units = 0
    if (d.bias) { const [low, high] = d.bias; slope = (low >>> 5 & 0x3ffffff) * (low & 16 ? -1 : 1) / 16; const o = new DataView(new ArrayBuffer(4)); o.setUint32(0, (high << 1 | low >>> 31) >>> 0); units = Math.trunc(o.getFloat32(0)) || 0 }
    const front = d.setup & 1, back = d.setup >>> 1 & 1
    return {
      label: `${d.vs} / ${d.ps}`,
      layout: device.createPipelineLayout({ bindGroupLayouts: [drawLayout, vl.layout, pl?.layout ?? emptyLayout] }),
      vertex: { module: x?.module ?? module(vs, `${vs.name} ${JSON.stringify([d.vk, ps?.modes, d.kinds, d.back])}`, { kinds: d.vk, modes: ps?.modes, inputs: d.kinds, back: d.back }), entryPoint: 'vs', buffers: d.buffers },
      ...(ps && { fragment: { module: module(ps, `${ps.name} ${JSON.stringify(d.pk)}`, { kinds: d.pk }), entryPoint: 'ps', targets } }),
      primitive: { topology: d.topology, stripIndexFormat: d.strip, frontFace: d.setup >>> 2 & 1 ? 'cw' : 'ccw', cullMode: front && !back ? 'front' : back && !front ? 'back' : 'none' },
      ...(d.depth && { depthStencil: { ...depthState(d.depth, d.dctl, d.masks, d.sops), ...(d.topology.startsWith('triangle') && { depthBias: units, depthBiasSlopeScale: slope }), ...(d.readOnly && { depthWriteEnabled: false }) } }) }
  }
  const BROKEN = {}
  const making = (key, d) => device.createRenderPipelineAsync(describe(d)).then((p) => { pipelines.set(key, p) }, (e) => { pipelines.set(key, BROKEN); tell(key, `pipeline refused: ${d.vs} / ${d.ps}: ${e.message.slice(0, 500)}`) })
  /** pipelines earlier runs needed, a few at a time and none while a draw waits: what the program needs now comes first */
  let urgent = 0
  function prepare(list, most = 4) {
    const start = performance.now(), rest = list[Symbol.iterator](); let made = 0
    const one = async () => {
      for (const d of rest) {
        while (urgent) await new Promise((r) => setTimeout(r, 20))
        const key = JSON.stringify(d); if (pipelines.has(key) || !byName.has(d.vs) || (d.ps && !byName.has(d.ps))) continue
        const p = making(key, d); pipelines.set(key, p); ++made; await p
      }
    }
    Promise.all(Array.from({ length: most }, one)).then(() => log(`graphics: ${made} pipelines made ahead in ${((performance.now() - start) / 1000).toFixed(1)} s`))
  }

  /* ---- vertices and indices that stay the same are kept on the GPU ---- */
  const kept = new Map(), keptMemo = memo(13, 4), KEEP = 1024
  function keep(base, size, usage) {
    if (size < KEEP || !readable(base, size)) return null
    words[0] = base; words[1] = base / 2 ** 32; words[2] = size; words[3] = usage
    let b = keptMemo.get(4)
    if (!b) { const key = `${base} ${size} ${usage}`; b = keptMemo.set(4, kept.get(key) ?? make(key)) }
    function make(key) { kept.set(key, (b = { id: ++ids, base, size, used: frame, made: -1, changes: 0, hashes: [] })); return b }
    const away = frame - b.used > ABSENT; if (frame - b.used > 600) b.changes = 0; b.used = frame
    if (b.changes > 3) return null // the program keeps rewriting it: copied at every draw
    if (b.checked !== frame) {
      b.checked = frame
      if (b.gpu && (away ? replaced : changed)(b, base, size)) { ++b.changes; doomed.push(b.gpu); b.gpu = null; held -= size; if (b.changes > 3) return null }
    }
    if (!b.gpu) { const start = performance.now(); held += size; b.hashes = hashes(base, size); b.gpu = device.createBuffer({ size: align(size, 4), usage: usage | U.STORAGE | U.COPY_DST }); queue.writeBuffer(b.gpu, 0, part(base, base + align(size, 4))); count.buffers = (count.buffers ?? 0) + 1; spent.buffers += performance.now() - start }
    return b.gpu
  }
  const ROOM = 1 << 30
  const evict = () => {
    keptMemo.clear(); textureMemo.clear(); groupMemo.clear()
    // what a lap shows comes again in the next one: it stays while there is room, and the longest unseen goes first
    const old = []
    for (const [k, b] of kept) if (frame - b.used > 600) { if (b.gpu) old.push([b.used, b.size, kept, k, b.gpu]); else kept.delete(k) }
    for (const [k, x] of textures) if (!x.texture) textures.delete(k); else if (frame - x.used > 600) old.push([x.used, x.l.total, textures, k, x.texture])
    if (held > ROOM) for (const [, bytes, from, k, gpu] of old.sort((a, b) => a[0] - b[0])) { gpu.destroy(); from.delete(k); held -= bytes; if (held <= ROOM * 0.9) break }
    if (groups.size > 20000) groups.clear()
  }
  /** whether a panel is large and reaches an edge of the picture: a background, a band or a fade, not a portrait that slides out.
   *  constants: its matrix first; w: the words of its vertices' stream */
  function reaches(constants, w, offset, n) { const [x0, y0, x1, y1] = extent(constants, w, offset, n) ?? WHOLE; return Math.max(x1 - x0, y1 - y0) >= 0.4 ? 1 : 0 }
  /** the part of the picture a panel takes, -1 to 1: [left, bottom, right, top], or null when it is not easy to tell */
  function extent(constants, w, offset, n, skip = 0) { // skip: the numbers given the matrix
    if (n > 1024 || u32[constants] !== 0 || u32[constants + 1] < 16 + skip) return null
    const m = constants + 2 + skip, start = u32[w] + u32[w + 1] * 2 ** 32 + u32[w + 3] + offset, stride = u32[w + 4]; if (start % 4 || stride % 4 || !readable(start, n * stride + 12)) return null
    const low = [1e9, 1e9], high = [-1e9, -1e9]
    for (let i = 0; i < n; ++i) {
      const v = (start + i * stride) / 4, to = (k) => f32[m + k] * f32[v] + f32[m + 4 + k] * f32[v + 1] + f32[m + 8 + k] * f32[v + 2] + f32[m + 12 + k], by = to(3)
      for (let k = 0; k < 2; ++k) { const x = to(k) / by; low[k] = Math.min(low[k], x); high[k] = Math.max(high[k], x) }
    }
    return [...low, ...high]
  }
  /** the same of each square of a draw that has several (not letters, which go together), or null */
  function squares(constants, w, offset, n, vertices) {
    const many = n / 6, corners = vertices / many; if (many < 2 || many > 24 || many % 1 || (corners !== 4 && corners !== 6)) return null
    const all = Array.from({ length: many }, (_, i) => extent(constants, w, offset + i * corners * u32[w + 4], corners)); return all.every(Boolean) ? all : null
  }
  /** where the constants whose words are at p are for the card, in units of 16 bytes; which: the stage and slot. Many are those of the draw before */
  const given = { at: new Int32Array(32), many: new Int32Array(32), batch: new Int32Array(32).fill(-1) }
  function constantsAt(p, which) {
    const m = u32[p + 1], from = p + 2
    if (given.batch[which] === batch && given.many[which] === m) { const old = given.at[which]; let i = 0; while (i < m && cb32[old + i] === u32[from + i]) ++i; if (i === m) return old / 4 }
    const at = align(cb.at, 16) / 4
    if (m < 64) for (let i = 0; i < m; ++i) cb32[at + i] = u32[from + i]; else cb32.set(u32.subarray(from, from + m), at)
    cb.at = (at + m) * 4; given.at[which] = at; given.many[which] = m; given.batch[which] = batch; return at / 4
  }
  /* ---- one draw ---- */
  /** what a program reads, in the queue's order: textures, then samplers; the slots from 16 up are not the engine's */
  const planOf = (e) => (e.plan ??= {
    slots: Object.keys(e.textures).map(Number).filter((s) => s < 16).map((slot) => ({ slot, declared: e.textures[slot], compare: compares(e, slot) })),
    extra: Object.keys(e.textures).map(Number).filter((s) => s >= 16).map((slot) => ({ slot, found: compares(e, slot) ? empty.depth : empty[e.textures[slot]] })),
    samplers: Object.keys(e.samplers).map(Number).filter((s) => s < 16) })
  const LETTER = { '2d': 0, '2d-array': 1, cube: 2, depth: 3 }, inputMemo = memo(11, 49), makingMemo = memo(12, 48), groupMemo = memo(14, 36), inputs = new Map(), makings = new Map()
  /** a program's vertex inputs as the words at q describe them */
  function inputsOf(vs, q) {
    const n = vs.inputs.length; words[0] = vs.index
    for (let i = 0; i < 3 * n; ++i) words[i + 1] = u32[q + i]
    const known = inputMemo.get(3 * n + 1); if (known) return known
    let key = vs.name
    for (let i = 0; i < n; ++i) key += ` ${u32[q + 3 * i]} ${u32[q + 3 * i + 1]} ${u32[q + 3 * i + 2]}`
    let x = inputs.get(key)
    if (x) return inputMemo.set(3 * n + 1, x)
    const attributes = [], kinds = {}, vin = []; let bad = false
    for (let i = 0; i < n; ++i, q += 3) {
      const slot = u32[q], f = slot === 15 ? ['float32x4', 'f', 0, 16] : vertexFormat(u32[q + 1])
      if (!f[0]) { tell(`vertex ${u32[q + 1]}`, `vertex format ${u32[q + 1].toString(16)} not known (${vs.name})`); bad = true }
      attributes.push({ location: i, slot, format: f[0], offset: u32[q + 2] }); kinds[vs.inputs[i]] = f[1]; vin[i] = f[2]
    }
    const slots = [...new Set(attributes.map((x) => x.slot))] // attributes that share a stream share a buffer
    x = { id: ++ids, attributes, kinds, vin, bad, slots, mine: slots.map((s) => attributes.filter((x) => x.slot === s).map((x) => ({ shaderLocation: x.location, format: x.format, offset: x.offset }))) }
    inputs.set(key, x); return x
  }
  /** the textures of a stage, whose words are at p */
  function stage(e, p) {
    const plan = planOf(e), found = []; let kinds = 0
    for (const x of plan.slots) { const r = ahead ? foresee(p, x.declared, x.compare) : resolve(u32, p, x.declared, x.compare); found.push(r); p += 8; kinds = kinds << 2 | LETTER[r.reads ? (r.reads.depth ? 'depth' : x.declared) : r.kind] }
    for (const x of plan.extra) found.push(x.found)
    return { e, plan, found, kinds, samplers: p, constants: p + 4 * plan.samplers.length }
  }
  /** what resolve will answer, without the texture */
  function foresee(k, declared, compare) {
    const base = u32[k] * 256 + (u32[k + 1] & 255) * 2 ** 40, s = ahead.get(base) ?? surfaces.get(base)
    if (!s || !(s.drawn || ahead.has(base))) return { kind: compare ? 'depth' : declared }
    if (declared === 'cube') return { kind: 'cube' }
    if (compare && !s.depth) return { kind: 'depth' }
    if (passTargets?.has(s) && !(s.depth && passTargets.readOnly)) return { reads: s }
    return { kind: s.depth ? 'depth' : declared, surface: s }
  }
  const kindsOf = (st) => { const all = {}; st.plan.slots.forEach((x, i) => { all[x.slot] = st.found[i].kind ?? (st.found[i].reads.depth ? 'depth' : x.declared) }); for (const x of st.plan.extra) all[x.slot] = x.found.kind; return all }
  const skipConstants = (p) => { while (u32[p] !== 0xffffffff) p += 2 + u32[p + 1]; return p + 1 }
  const TOPOLOGY = ['point-list', 'line-list', 'line-strip', 'triangle-list', 'triangle-strip', 'triangle-list', 'triangle-list'] // by the engine's own numbers; 5 fan, 6 quads: made into lists
  function draw(k) {
    const vs = programs[u32[k + 2]], ps = u32[k + 3] === 0xffffffff ? null : programs[u32[k + 3]], n = u32[k + 4], isize = u32[k + 5], prim = u32[k + 8]
    const iaddr = u32[k + 6] + u32[k + 7] * 2 ** 32, ibase = u32[k + 9] + u32[k + 10] * 2 ** 32, ibytes = u32[k + 11]
    const V = k + 12, scissorOn = u32[k + 18], X = k + 19, blend = u32[k + 23], mask = u32[k + 24], setup = u32[k + 25], dctl = u32[k + 26], masks = u32[k + 27], sops = u32[k + 28], rasterLow = u32[k + 29], rasterHigh = u32[k + 30]
    let q = k + 31
    const targets = targetsOf(q), { depth, colors, width, height, same, useDepth } = targets; q += TARGETS
    if (!depth && !colors.length) return
    /* vertex inputs */
    const input = inputsOf(vs, q), streams = []; q += 3 * vs.inputs.length
    const strides = [], used = u32[q++]
    for (let m = used; m; m &= m - 1) { const s = 31 - Math.clz32(m & -m); streams[s] = q; strides.push(u32[q + 4]); q += 5 }
    if (input.bad) return
    /* the pass: another one when the targets change, or when a target is about to be read */
    const vt = q
    if (!same) { tell('sizes', `targets of different sizes in one draw: ${colors.map((s) => s?.w ?? 0)}, ${depth?.w}`); if (!colors.length) return }
    /* textures and samplers; the queue's layout: vs textures, samplers, constants, then ps's */
    passTargets = targets.set; passTargets.readOnly = !(dctl >>> 2 & 1) && !(dctl & 1 && masks >>> 16 & 255)
    const a = stage(vs, vt); let psAt = skipConstants(a.constants), gs = null, gsConstants = 0
    if (vs.kind === 'es') { gs = programs[u32[psAt]]; gsConstants = psAt + 1; psAt = skipConstants(gsConstants) }
    const b = ps ? stage(ps, psAt) : null
    let readOnly = false; if (useDepth) for (const st of [a, b]) if (st) for (const r of st.found) if (r.surface === useDepth) readOnly = true
    /* pipeline */
    const bias = (setup >>> 11 & 3) && (rasterLow || rasterHigh)
    const back = !!view && !each && n === 6 && vs.name.startsWith('Unlit_') // perhaps the wall behind a menu's kart
    let m = 0; const put = (v) => { words[m++] = v }
    put(input.id); put(u32[k + 3]); put(gs ? gs.index : -1); put(prim << 8 | isize); put(a.kinds); put(b ? b.kinds : 0); put(useDepth ? formatNumber(useDepth.format) : 0); put(blend); put(mask); put(setup & 0x1807 | (readOnly ? 1 << 30 : 0) | (back ? 1 << 29 : 0))
    put(bias ? rasterLow : 0); put(bias ? rasterHigh : 0); put(dctl & 0x7007f7); put(masks & 0xffff00); put(sops); put(colors.length); for (let i = 0; i < colors.length; ++i) put(colors[i] ? formatNumber(colors[i].format) : 0); for (const v of strides) put(v)
    let made = makingMemo.get(m), quick = null
    if (!made) { quick = words.slice(0, m); made = makings.get(quick.join()); if (made) makingMemo.set(m, made) }
    if (!made) {
      const topology = TOPOLOGY[prim] ?? 'triangle-list', indexed = !!isize || prim === 5 || prim === 6, vk = kindsOf(a), pk = b ? kindsOf(b) : null
      if (input.slots.length > 8) { tell('streams', `${input.slots.length} vertex buffers in one draw (${vs.name})`); return }
      if (gs && topology !== 'triangle-list') { tell('geometry', `a geometry program on ${topology}`); return }
      let buffers = input.slots.map((slot, i) => ({ arrayStride: slot === 15 ? 0 : u32[streams[slot] + 4], attributes: input.mine[i] })), expand
      if (gs) { // no vertex buffers: the program reads the same places by itself
        const list = input.slots.filter((s) => s !== 15); buffers = []
        expand = { gs: gs.name, options: { modes: ps?.modes, inputs: input.attributes.map((x) => ({ stream: list.indexOf(x.slot), format: x.format, offset: x.offset })), streams: list.length, indexed }, bindings: [...list.keys(), ...(indexed ? [8] : [])] }
      }
      const about = { vs: vs.name, ps: ps?.name, vk, pk, kinds: input.kinds, buffers, colors: Array.from(colors, (s) => s?.format ?? null), depth: useDepth?.format, blend, mask, setup: setup & 0x1807,
        bias: bias ? [rasterLow, rasterHigh] : 0, dctl: dctl & 0x7007f7, masks: masks & 0xffff00, sops, topology, strip: topology.endsWith('strip') && indexed ? (isize === 2 ? 'uint16' : 'uint32') : undefined, readOnly, expand, ...(back && { back }) }
      const key = JSON.stringify(about)
      if (!pipelines.has(key)) { const p = making(key, about); ++urgent; p.then(() => { --urgent }); pipelines.set(key, p); count.pipelines = (count.pipelines ?? 0) + 1; fresh.push(about) } // made on the side: this draw is tried again when it is ready
      made = { key, expand, pipeline: null, vl: expand ? expansion(expand, vs).layout : groupLayout(vs, vk, 'vs'), pl: ps ? groupLayout(ps, pk, 'ps') : null }
      makings.set(quick.join(), made)
    }
    if (ahead) return
    const pipeline = made.pipeline ?? pipelines.get(made.key)
    if (pipeline instanceof Promise) {
      // one thing of the scene appears some pictures later, rather than all of them stopping; not what is drawn only now and then. The scene's
      // solid things go to four targets at once, and it is drawn anew in every picture: there also as a race begins, when its surfaces are new
      if (useDepth && dctl >>> 1 & 1 && (colors.length === 4 || [useDepth, ...colors].every((s) => !s || s.steady > 30))) { passTargets = null; count.later = (count.later ?? 0) + 1; return }
      throw new Later(pipeline)
    }
    made.pipeline = pipeline
    if (pipeline === BROKEN) return
    // a target that is also read: the draw reads what it held before (a copy)
    for (const st of [a, b]) if (st) for (let i = 0; i < st.plan.slots.length; ++i) if (st.found[i].reads) {
      const s = st.found[i].reads, { declared } = st.plan.slots[i]; endPass(); passTargets = new Set()
      s.copy ??= { id: ++ids, views: new Map(), texture: device.createTexture({ size: [s.w, s.h], format: untyped(s.format), usage: T.TEXTURE_BINDING | T.COPY_DST, viewFormats: untyped(s.format) === 'rgba8unorm' ? ['rgba8unorm-srgb'] : [] }), format: s.format, depth: s.depth }
      commands().copyTextureToTexture({ texture: s.texture }, { texture: s.copy.texture }, [s.w, s.h]); count.selfReads = (count.selfReads ?? 0) + 1
      const t = descriptor(u32, (st === a ? vt : psAt) + 8 * i); st.found[i] = { id: s.copy.id, view: surfaceView(s.copy, s.depth ? '2d' : declared, textureFormat(t.dfmt, t.nfmt)), kind: s.depth ? 'depth' : declared, order: order(t, s.swap) }
    }
    /* room for this draw's data, or the batch goes out first */
    let bytes = gs ? 65536 : 0; for (const st of [a, b]) if (st) for (let p = st.constants; u32[p] !== 0xffffffff; p += 2 + u32[p + 1]) bytes += align(u32[p + 1] * 4, 16)
    if (room(cb, bytes, 16) < 0 || room(info, 4 * INFO, INFO) < 0 || ib.at + n * 8 + 16 > ib.bytes || vb.at > vb.bytes * 0.75) flush()
    /* constants */
    const base = room(info, INFO, INFO), I = base / 4; info.at = base + INFO; info32.fill(0, I, I + 128)
    for (const st of [a, b]) if (st) {
      const table = st === a ? 0 : 80, orders = I + table + 16
      for (let p = st.constants; u32[p] !== 0xffffffff; p += 2 + u32[p + 1]) info32[I + table + u32[p]] = constantsAt(p, u32[p] + (table ? 16 : 0))
      for (let i = 0; i < st.plan.slots.length; ++i) info32[orders + st.plan.slots[i].slot] = st.found[i].order ?? 0
    }
    for (let i = 0; i < vs.inputs.length; ++i) info32[I + 48 + vs.inputs[i]] = input.vin[i]
    /* indices */
    let count_ = n, ibuf = ib.gpu, first = 0, format = isize === 2 ? 'uint16' : 'uint32', indexed = !!isize, ioffset = 0, most = -1
    if (isize && !readable(iaddr, n * isize)) return
    const highest = () => (most < 0 ? (most = isize ? Number(tools.highest(BigInt(iaddr), n, isize)) : n - 1) : most)
    if (prim === 5 || prim === 6) {
      const get = !isize ? (i) => i : isize === 2 ? (i) => u8[iaddr + 2 * i] | u8[iaddr + 2 * i + 1] << 8 : (i) => u32[iaddr / 4 + i]
      const o = align(ib.at, 4) / 4; let w = o
      if (prim === 5) for (let i = 1; i + 1 < n; ++i) { ib32[w++] = get(0); ib32[w++] = get(i); ib32[w++] = get(i + 1) }
      else for (let i = 0; i + 3 < n; i += 4) { ib32[w++] = get(i); ib32[w++] = get(i + 1); ib32[w++] = get(i + 2); ib32[w++] = get(i); ib32[w++] = get(i + 2); ib32[w++] = get(i + 3) }
      count_ = w - o; ioffset = o * 4; ib.at = w * 4; indexed = true; format = 'uint32'
    } else if (isize) {
      const whole = iaddr >= ibase && iaddr + n * isize <= ibase + ibytes && (iaddr - ibase) % isize === 0 ? keep(ibase, ibytes, U.INDEX) : null
      if (whole) { ibuf = whole; first = (iaddr - ibase) / isize } else { const o = align(ib.at, 4); ib.cpu.set(u8.subarray(iaddr, iaddr + n * isize), o); ib.at = o + n * isize; ioffset = o }
    }
    /* vertices */
    const fed = [], at = []
    for (const slot of input.slots) {
      if (slot === 15) { fed.push(nothing); at.push(0); continue }
      const w = streams[slot], sbase = u32[w] + u32[w + 1] * 2 ** 32, size = u32[w + 2], stride = u32[w + 4]; let offset = u32[w + 3]
      let gpu = size && offset < size ? keep(sbase, size, U.VERTEX) : null
      if (!gpu) {
        const need = (highest() + 1) * stride + (stride ? 0 : 64), start = sbase + offset
        if (!readable(start, need)) { tell(`stream ${vs.name}`, `vertices out of memory for ${vs.name}: ${start.toString(16)}, ${need} bytes`); return }
        const o = room(vb, need + 4, 4)
        if (o < 0) { if (need > vb.bytes / 2) { tell('huge', `a draw with ${need} bytes of vertices is left out`); return } tell('vertex room', 'the vertex buffer filled up within one draw'); return }
        vb.cpu.set(u8.subarray(start, start + need), o); vb.at = o + need; gpu = vb.gpu; offset = o
      }
      if (offset % 4) { tell('unaligned', `unaligned vertices (${vs.name})`); return }
      fed.push(gpu); at.push(offset)
    }
    const gui = !!view && (vs.panel ??= isPanel(vs.name)); let places = null
    const film = !!view && vs.name === FILM && width === (each ? each.size[0] : canvas.width); if (film) { filmed = frame; halves?.film?.() }
    // over a film a picture narrower than 16:9 has its text (how to skip it) too far to the right
    if (gui && !each) info32[I + 47] = view[1] < 1 && filmed === frame && isText(vs.name) && (extent(a.constants, streams[input.attributes[0].slot], input.attributes[0].offset, highest() + 1)?.[0] ?? 0) > 0.8 ? 1 : 0
    if (each && width === each.size[0] && height === each.size[1]) {
      if (gui) { places = halves.panel(extent(a.constants, streams[input.attributes[0].slot], input.attributes[0].offset, highest() + 1), relic(), () => (isText(vs.name) ? null : squares(a.constants, streams[input.attributes[0].slot], input.attributes[0].offset, n, highest() + 1))); if (!places.length) return }
      else if (!useDepth || !(dctl & 2)) places = halves.beside(relic())
    } else if (gui && each) { info32[I + 45] = ONE; info32[I + 46] = 0 } else if (gui) info32[I + 44] = reaches(a.constants, streams[input.attributes[0].slot], input.attributes[0].offset, highest() + 1)
    // the letters of a CTR challenge for two, which the game lays out for one: where both see them, off the first player's fruit
    if (coop && u32[coop / 4 + 1] === 2 && (vs.letters ??= LETTERS.test(vs.name)) && width === (each ? each.size[0] : canvas.width)) places = letters(extent(a.constants, streams[input.attributes[0].slot], input.attributes[0].offset, highest() + 1, 32), !!each) ?? places
    let g1 = null
    if (gs) {
      const entries = []
      input.slots.forEach((slot, i) => { if (slot === 15) return; const k = entries.length; info32[I + 16 + 2 * k] = at[i]; info32[I + 17 + 2 * k] = u32[streams[slot] + 4]; entries.push({ binding: k, resource: { buffer: fed[i] } }) })
      if (indexed) { info32[I + 32] = ioffset + first * (format === 'uint16' ? 2 : 4); info32[I + 33] = format === 'uint16' ? 2 : 4; entries.push({ binding: 8, resource: { buffer: ibuf } }) }
      const c = align(cb.at, 16), p = gsConstants, m = u32[p] === 0 ? u32[p + 1] : 0; cb32.set(u32.subarray(p + 2, p + 2 + m), c / 4); cb.at = c + m * 4; info32[I + 34] = c / 16 // its only buffer is number 0
      const name = `expand ${made.vl.id} ${entries.map((e) => viewId(e.resource.buffer))}`; g1 = groups.get(name)
      if (!g1) groups.set(name, (g1 = device.createBindGroup({ layout: made.vl.layout, entries })))
      fed.length = 0; indexed = false
    }
    /* the pass and the draw */
    let wantedPass = targets.keys[+readOnly]
    if (!wantedPass) { wantedPass = `${useDepth?.id} ${readOnly}`; for (let i = 0; i < colors.length; ++i) wantedPass += colors[i] ? ` ${colors[i].id} ${colors[i].format}` : ' -'; targets.keys[+readOnly] = wantedPass }
    if (wantedPass !== passKey || !pass) {
      endPass(); passKey = wantedPass; bound = unbound()
      pass = commands().beginRenderPass({ colorAttachments: Array.from(colors, (s) => (s ? { view: s.target, loadOp: 'load', storeOp: 'store' } : null)),
        ...(useDepth && { depthStencilAttachment: { view: useDepth.target, ...(readOnly ? { depthReadOnly: true } : { depthLoadOp: 'load', depthStoreOp: 'store' }), ...(useDepth.format.endsWith('stencil8') && (readOnly ? { stencilReadOnly: true } : { stencilLoadOp: 'load', stencilStoreOp: 'store' })) } }) })
      count.passes = (count.passes ?? 0) + 1
    }
    passTargets = null
    for (const s of colors) if (s) { s.drawn = true; seenIn(s) }
    if (useDepth) { useDepth.drawn = true; seenIn(useDepth) }
    if (bound.pipeline !== pipeline) pass.setPipeline((bound.pipeline = pipeline))
    pass.setBindGroup(0, drawGroup, [base])
    g1 ??= group(a, made.vl); const g2 = ps ? group(b, made.pl) : emptyGroup
    if (bound.g1 !== g1) pass.setBindGroup(1, (bound.g1 = g1))
    if (bound.g2 !== g2) pass.setBindGroup(2, (bound.g2 = g2))
    for (let i = 0; i < fed.length; ++i) if (bound.buffers[i] !== fed[i] || bound.offsets[i] !== at[i]) pass.setVertexBuffer(i, (bound.buffers[i] = fed[i]), (bound.offsets[i] = at[i]))
    // the engine counts heights from the bottom of the target
    let vx = i32[V], vy = i32[V + 1], vw = i32[V + 2], vh = i32[V + 3]; const upTo = (y, h) => (y + h <= height ? height - y - h : y)
    if (film && vw === width && width / height > 16 / 9) { vw = Math.round(height * 16 / 9); vx += (width - vw) >> 1 } // the game would stretch it over a wider one
    viewport(vx, upTo(vy, vh), Math.max(0, vw), Math.max(0, vh), Math.min(1, Math.max(0, f32[V + 4])), Math.min(1, Math.max(0, f32[V + 5])))
    let x0 = 0, y0 = 0, x1 = width, y1 = height
    if (scissorOn) { const w = i32[X + 2], h = i32[X + 3], y = height - i32[X + 1] - h; x0 = Math.min(width, Math.max(0, i32[X])); y0 = Math.min(height, Math.max(0, y)); x1 = Math.min(width, Math.max(x0, i32[X] + w)); y1 = Math.min(height, Math.max(y0, y + h)) }
    if (places) {
      if (indexed) indices(ibuf, format, ioffset)
      const top = upTo(vy, vh), numbers = new Float32Array(info32.buffer)
      places.forEach(([by, to, low, high, up = 0, from = 0, many = 0], i) => { // the same draw in each half, or some of its squares, with numbers of its own
        let at = base; if (i) { at = info.at; info.at += INFO; info32.copyWithin(at / 4, I, I + 128) }
        if (gui) { numbers[at / 4 + 45] = by; numbers[at / 4 + 46] = to } else viewport(vx + to * vw / 2, top - up * vh / 2, Math.max(0, vw), Math.max(0, vh), Math.min(1, Math.max(0, f32[V + 4])), Math.min(1, Math.max(0, f32[V + 5])))
        const px = (x) => Math.round((x + 1) / 2 * width), cut = (x) => (gui ? px((x / width * 2 - 1) * by + to) : x + Math.round(to * vw / 2))
        const l = Math.max(px(low), scissorOn ? Math.min(width, cut(x0)) : 0), r = Math.min(px(high), scissorOn ? Math.max(0, cut(x1)) : width); if (r <= l) return
        scissor(l, y0, r - l, y1 - y0); pass.setBindGroup(0, drawGroup, [at]); if (useDepth && dctl & 1) stencil([sops & 15, sops >>> 4 & 15, sops >>> 8 & 15].includes(4) ? masks >>> 24 : masks & 255)
        if (indexed) pass.drawIndexed(many * 6 || count_, 1, first + from * 6); else pass.draw(made.expand ? Math.floor(n / 3) * gs.corners : many * 6 || n, 1, from * 6)
      })
      count.draws = (count.draws ?? 0) + places.length; return
    }
    if (view && scissorOn && isPanel(vs.name)) { // it goes with the panels, moved in shaders.mjs
      const moved = (v, low, size, by) => (v <= low + 1 || v >= low + size - 1 ? v : Math.round(low + size / 2 + (v - low - size / 2) * by)), top = upTo(vy, vh)
      x0 = moved(x0, vx, vw, view[0]); x1 = moved(x1, vx, vw, view[0]); y0 = moved(y0, top, vh, view[1]); y1 = moved(y1, top, vh, view[1])
    }
    scissor(x0, y0, x1 - x0, y1 - y0)
    if (useDepth && dctl & 1) { const operand = [sops & 15, sops >>> 4 & 15, sops >>> 8 & 15].includes(4); stencil(operand ? masks >>> 24 : masks & 255) }
    if (indexed) { indices(ibuf, format, ioffset); pass.drawIndexed(count_, 1, first) } else pass.draw(made.expand ? Math.floor(n / 3) * gs.corners : n)
    count.draws = (count.draws ?? 0) + 1
  }
  /** the bind group of a stage: what it reads, and how */
  function group(st, l) {
    const n = st.found.length, m = st.plan.samplers.length
    for (let i = 0; i < m; ++i) chosen[i] = sampler(u32, st.samplers + 4 * i, st.e.samplers[st.plan.samplers[i]], l.near[st.plan.samplers[i]])
    words[0] = l.id; for (let i = 0; i < n; ++i) words[1 + i] = viewId(st.found[i].view); for (let i = 0; i < m; ++i) words[1 + n + i] = chosen[i].id
    let g = groupMemo.get(1 + n + m); if (g) return g
    const key = words.slice(0, 1 + n + m).join(); g = groups.get(key)
    if (!g) {
      const slots = [...st.plan.slots, ...st.plan.extra]
      groupMemo.set(1 + n + m, g = device.createBindGroup({ layout: l.layout, entries: [...st.found.map((r, i) => ({ binding: slots[i].slot, resource: r.view })), ...chosen.slice(0, m).map((x, i) => ({ binding: 64 + st.plan.samplers[i], resource: x.sampler }))] })); groups.set(key, g)
    } else groupMemo.set(1 + n + m, g)
    return g
  }
  const chosen = []
  /** steady: for how many pictures in a row a surface has been drawn to */
  const seenIn = (s) => { if (s.last !== frame) { s.steady = s.last === frame - 1 ? s.steady + 1 : 0; s.last = frame } }
  let viewCount = 0
  const viewId = (v) => (v.number ??= ++viewCount)

  /* ---- clears, copies, the screen ---- */
  function clear(k) {
    const flags = u32[k + 2], value = { r: f32[k + 3], g: f32[k + 4], b: f32[k + 5], a: f32[k + 6] }; let q = k + 9
    const depth = flags & 6 ? depthTarget(u32, q) : null; q += 4
    const colors = []; if (flags & 1) for (let i = 0; i < 8; ++i) { const s = colorTarget(u32, q + 3 * i); if (s) colors.push(s) }
    endPass()
    for (const s of colors) { commands().beginRenderPass({ colorAttachments: [{ view: s.target, loadOp: 'clear', storeOp: 'store', clearValue: value }] }).end(); s.drawn = true }
    if (depth) {
      const stencil = depth.format.endsWith('stencil8')
      commands().beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.target, depthStoreOp: 'store', ...(flags & 2 ? { depthLoadOp: 'clear', depthClearValue: Math.min(1, Math.max(0, f32[k + 8])) } : { depthLoadOp: 'load' }),
        ...(stencil && { stencilStoreOp: 'store', stencilLoadOp: flags & 4 ? 'clear' : 'load', stencilClearValue: u32[k + 7] & 255 }) } }).end(); depth.drawn = true
    }
  }
  const blit = device.createShaderModule({ code: BLIT }), blits = new Map()
  const blitPipeline = (entry, format, type) => { const key = `${entry} ${format} ${type}`; let p = blits.get(key); if (!p) {
    const layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: type } }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: {} }] })
    p = device.createRenderPipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), vertex: { module: blit, entryPoint: 'vs' }, fragment: { module: blit, entryPoint: entry, targets: [{ format }] } }); blits.set(key, p) } return p }
  function through(entry, view, depth, target, format, numbers, area) {
    const at = room(info, INFO, INFO); if (at < 0) { flush(); return through(entry, view, depth, target, format, numbers, area) }
    info.at = at + INFO; new Float32Array(info.cpu.buffer, at, 4).set(numbers)
    const p = blitPipeline(entry, format, depth ? 'unfilterable-float' : 'unfilterable-float'), e = commands().beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }] })
    e.setPipeline(p); e.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }, { binding: 1, resource: { buffer: info.gpu, offset: at, size: 16 } }] }))
    if (area) e.setScissorRect(...area)
    e.draw(3); e.end()
  }
  function copy(k) { // kCopyTexture: from x, y, to x, y, width, height (-1: all), levels; y from the bottom
    const s = descriptor(u32, k + 2), d = descriptor(u32, k + 10), p = i32.subarray(k + 18, k + 26)
    if (p[0] < 0 || p[1] < 0 || p[2] < 0 || p[3] < 0) return
    const from = surfaces.get(s.base), format = textureFormat(d.dfmt, d.nfmt)
    if (p[6] || p[7] || !format || format in PACKED || isBlock(d.dfmt)) return tell(`copy ${p[6]} ${p[7]} ${format}`, `copy not done: levels ${p[6]} -> ${p[7]}, ${format}`)
    let source, depth = false, swap = 0
    if (from?.drawn) { source = from; depth = from.depth; swap = from.swap } else {
      const x = loadTexture(u32, k + 2); if (!x.texture) return
      source = { texture: x.texture, format: x.format }
    }
    let w = p[4] >= 0 ? p[4] : s.width, h = p[5] >= 0 ? p[5] : s.height
    const sx = Math.min(p[0], s.width - 1), sy = Math.min(p[1], s.height - 1), dx = Math.min(p[2], d.width - 1), dy = Math.min(p[3], d.height - 1)
    w = Math.min(w, s.width - sx, d.width - dx); h = Math.min(h, s.height - sy, d.height - dy)
    const st = s.height - sy - h, dt = d.height - dy - h
    endPass()
    const to = makeSurface(d.base, d.width, d.height, format, swap, 'copy'); if (to === from) return
    if (!depth && untyped(source.format) === untyped(to.format)) commands().copyTextureToTexture({ texture: source.texture, origin: [sx, st] }, { texture: to.texture, origin: [dx, dt] }, [w, h])
    else through('copy', source.texture.createView({ aspect: depth ? 'depth-only' : 'all', dimension: '2d', arrayLayerCount: 1, mipLevelCount: 1 }), depth, to.target, to.format, [sx - dx, st - dt, 0, 0], [dx, dt, w, h])
    to.drawn = true
  }
  /** the pictures as video frames too, h lines high, for an online session (stream.mjs): to(frame) takes them, waiting is a shared count of those it
   *  still has, which it takes down; to null: no more. They are read back from here, since the browser's own ways to capture a canvas starve in a race */
  let far = null
  function send(to, h, waiting) {
    for (const b of far?.free ?? []) b.destroy(); far = null; if (!to) return
    const w = Math.round(h * canvas.width / canvas.height / 2) * 2, row = align(w, 256), size = [w, h * 2]
    far = { w, h, row, size, to, sent: 0, waiting, free: [0, 1, 2].map(() => device.createBuffer({ size: row * size[1], usage: U.COPY_DST | U.MAP_READ })), texture: device.createTexture({ size, format: 'r8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC }) }
  }
  function sendPicture(s) {
    const f = far; if (f && performance.now() - f.sent < 14) return null // no more than sixty a second
    if (!f || !f.free.length || Atomics.load(f.waiting, 0) > 2) return null // the encoder is behind: this one is left out
    f.sent = performance.now(); const buffer = f.free.pop(), timestamp = performance.now() * 1000
    through('video', surfaceView(s, '2d', untyped(s.format)), false, f.texture.createView(), 'r8unorm', [...(each ? halves.region(1) : [0, 0]), f.w, f.h])
    commands().copyTextureToBuffer({ texture: f.texture }, { buffer, bytesPerRow: f.row }, f.size)
    return () => buffer.mapAsync(GPUMapMode.READ).then(() => {
      if (far !== f) return buffer.destroy()
      const { row, w, h } = f, frame = new VideoFrame(buffer.getMappedRange(), { format: 'I420', codedWidth: w, codedHeight: h, timestamp, colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
        layout: [{ offset: 0, stride: row }, { offset: row * h, stride: row }, { offset: row * h * 1.5, stride: row }] })
      buffer.unmap(); f.free.push(buffer); Atomics.add(f.waiting, 0, 1); f.to(frame) }).catch((e) => tell(`video ${e.message}`))
  }
  /* pictures the card has yet to finish: with more than two the program waits, or what the player presses would show later and later */
  let unfinished = 0, caughtUp = null
  const paced = async () => { while (unfinished > 2) await new Promise((r) => { caughtUp = r }); caughtUp = null }
  /** the time of a crystal challenge or a relic race for two, and the count of the crystals, as long as coop.c goes on telling them (not in a pause) */
  let challenge = null, steps = 0, stepped = 0
  function overlay(s) {
    const c = coop / 4, now = performance.now(); if (u32[c + 4] !== steps) { steps = u32[c + 4]; stepped = now }
    if (u32[c + 1] !== 2 || !u32[c + 2] || now - stepped > 150) return
    const format = untyped(s.format); challenge ??= clock(device)
    challenge(commands(), s.texture.createView({ format, dimension: '2d', arrayLayerCount: 1, mipLevelCount: 1 }), format, s.w, s.h, !!each, u32[c + 2] - 1, u32[c + 3] & 0xffff, u32[c + 3] >>> 16)
  }
  let shown = 0, last = performance.now(), before = last, longest = 0, behind = 0, late = 0, uneven = 0, told = 0, wantPicture = null
  function flip(k) {
    const base = u32[k + 2] + u32[k + 3] * 2 ** 32, s = surfaces.get(base)
    endPass(); if (s && coop) overlay(s)
    if (s && context) through('show', surfaceView(s, '2d', untyped(s.format)), false, context.getCurrentTexture().createView(), screenFormat, [...(each ? halves.region(0) : [0, 0]), canvas.width, canvas.height])
    else if (!s) tell(`flip ${base}`, `the screen shows ${base.toString(16)}, where nothing was drawn`)
    const sent = s && sendPicture(s); let picture = null
    if (s && wantPicture && untyped(s.format).startsWith('rgba8')) {
      const row = align(s.w * 4, 256), buffer = device.createBuffer({ size: row * s.h, usage: U.COPY_DST | U.MAP_READ }); picture = { buffer, row, w: s.w, h: s.h, done: wantPicture }; wantPicture = null
      commands().copyTextureToBuffer({ texture: s.texture }, { buffer, bytesPerRow: row }, [s.w, s.h])
    }
    flush(); sent?.(); ++frame; ++shown; if (each) halves.next(sharing())
    const now = performance.now(); ++unfinished; queue.onSubmittedWorkDone().then(() => { behind = Math.max(behind, performance.now() - now); --unfinished; caughtUp?.() })
    if (picture) picture.buffer.mapAsync(GPUMapMode.READ).then(() => picture.done(picture.w, picture.h, picture.row, new Uint8Array(picture.buffer.getMappedRange()).slice()))
    if (frame % 128 === 0) evict()
    const t = performance.now(); longest = Math.max(longest, t - before); if (t - before > 34) ++late; if (t - before > 21) ++uneven
    if (t - before > 34 && ++told <= 4) log(`graphics: ${(t - before).toFixed(0)} ms for picture ${frame}: ${Object.entries(spent).filter(([k, v]) => k !== 'bytes' && v >= 1).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', ')}${spent.bytes ? ` (${(spent.bytes / 1e6).toFixed(1)} MB)` : ''}`)
    before = t; for (const k in spent) spent[k] = 0
    if (t - last > 5000) { log(`graphics: ${(shown * 1000 / (t - last)).toFixed(1)} frames a second, ${late} late, ${uneven} over 21 ms, the longest ${longest.toFixed(0)} ms, the card ${behind.toFixed(0)} ms behind, busy ${(100 - idle * 100 / (t - last)).toFixed(0)}%, ${(held / 1e6).toFixed(0)} MB kept; ${Object.entries(count).map(([k, v]) => `${k} ${v}`).join(', ')}`); shown = 0; idle = 0; last = t; longest = 0; behind = 0; late = 0; uneven = 0; told = 0; for (const k of ['waited', 'later', 'draws', 'passes', 'selfReads', 'refreshed']) delete count[k] }
  }

  /* ---- the queue ---- */
  /** starts making what the rest of this frame needs, as far as it is in the queue */
  let looked = 0
  function look(from, to) {
    if ((from - looked | 0) < 0) return // already seen
    ahead = new Map()
    try {
      for (let at = from, n = 0; at !== to && n < 6000; ++n) {
        const k = ring + (at & ringWords - 1), kind = u32[k]
        if (kind === FLIP) break
        if (kind === DRAW) draw(k); else if (kind === CLEAR) { const f = u32[k + 2]; if (f & 6) depthTarget(u32, k + 9); if (f & 1) for (let i = 0; i < 8; ++i) colorTarget(u32, k + 13 + 3 * i) }
        else if (kind === COPY) { const d = descriptor(u32, k + 10), format = textureFormat(d.dfmt, d.nfmt); if (format && !(format in PACKED) && !isBlock(d.dfmt)) makeSurface(d.base, d.width, d.height, format, 0, 'copy') }
        at = looked = at + u32[k + 1] >>> 0
      }
    } catch (e) { tell(`ahead ${e.message}`, `looking ahead: ${e.stack?.slice(0, 400)}`) }
    ahead = null; passTargets = null
  }
  let running = true, idle = 0
  async function run() {
    Atomics.store(i32, S + 2, 1)
    let done = 0
    while (running) {
      views()
      let read = Atomics.load(u32, S + 1) >>> 0; const written = Atomics.load(u32, S) >>> 0
      if (read === written) { Atomics.notify(i32, S + 1); const t = performance.now(), w = Atomics.waitAsync(i32, S, written | 0, 100); if (w.async) await w.value; const n = performance.now() - t; idle += n; spent.program += n; continue }
      const k = ring + (read & ringWords - 1), kind = u32[k], size = u32[k + 1]
      try { if (kind === DRAW) for (;;) { try { draw(k); break } catch (e) { if (!(e instanceof Later)) throw e; passTargets = null; look(read + size >>> 0, written); const t = performance.now(); ++urgent; await e.ready; --urgent; spent.pipelines += performance.now() - t; count.waited = (count.waited ?? 0) + Math.round(performance.now() - t); views() } } else if (kind === CLEAR) clear(k); else if (kind === COPY) copy(k); else if (kind === FLIP) flip(k) } catch (e) { passTargets = null; tell(e.message, `${e.stack?.slice(0, 500)}`) }
      Atomics.store(u32, S + 1, read + size >>> 0); if (kind === FLIP || (++done & 15) === 0) Atomics.notify(i32, S + 1)
      if (kind === FLIP && unfinished > 2) { const t = performance.now(); await paced(); const n = performance.now() - t; idle += n; spent.card += n }
      if (kind === FLIP || done % 4000 === 0) await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r() }; c.port2.postMessage(0) })
    }
  }
  return { run, prepare, fresh, frames: () => frame, send, stop: () => { running = false }, picture: () => new Promise((r) => { wantPicture = (...x) => r(x) }), count, complaints, device }
}
