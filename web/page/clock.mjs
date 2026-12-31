// What the game leaves out when two play a crystal challenge or a relic race (web/recomp/coop.c): the time, in both halves, and the crystals taken,
// in the first player's (the second's has the game's own; a relic race's crates are counted between the two). Drawn here on the finished picture, so that a friend far away sees it too.
const GLYPHS = '0123456789:/x', CELL = [64, 96], ICONS = { watch: GLYPHS.length, crystal: GLYPHS.length + 1 }, CELLS = GLYPHS.length + 2, MOST = 40
const WIDE = { ':': 0.3, '/': 0.45, x: 0.55 } // how much of a cell's width a letter takes; a digit 0.62
/** hundredths of a second -> as the game writes it, 1:11:08 */
export const written = (t) => `${Math.floor(t / 6000)}:${String(Math.floor(t / 100) % 60).padStart(2, '0')}:${String(t % 100).padStart(2, '0')}`
/** where each sign goes: [cell, left, top, width, height] in pixels, in a picture w by h whose halves are two pictures (each) or one with the panels
 *  of a 16:9 one in its middle; time in hundredths of a second, taken and total: crystals, or none in a
 *  relic race, where the time to beat is below the first player's, the clock a
 *  little higher, and the second's beside the count of the crates, which each has in the middle when each has a picture */
export function signs(w, h, each, time, taken, total) {
  const unit = each ? h : Math.min(h, w * 9 / 16), top = (h - unit) / 2 + unit * (total ? 0.065 : 0.025), out = []
  const text = (string, x, size) => { for (const c of string) { out.push([GLYPHS.indexOf(c), x, top + (unit * 0.1 - size) / 2, size * CELL[0] / CELL[1], size]); x += size * (WIDE[c] ?? 0.62) * 0.72 } return x }
  for (const half of [0, 1]) { const x = half * w / 2 + unit * (total ? 0.06 : each ? 0.44 : half ? 0.22 : 0.06); out.push([ICONS.watch, x, top + unit * 0.01, unit * 0.08 * CELL[0] / CELL[1], unit * 0.08]); text(written(time), x + unit * 0.055, unit * 0.068) }
  if (!total) return out
  let x = w / 2 - unit * 0.33; out.push([ICONS.crystal, x, top - unit * 0.012, unit * 0.125 * CELL[0] / CELL[1], unit * 0.125]); x += unit * 0.072
  text(`/${total}`, text(String(taken).padStart(2, '0'), text('x', x, unit * 0.055), unit * 0.095) + unit * 0.004, unit * 0.062)
  return out
}
function atlas() {
  const c = new OffscreenCanvas(CELL[0] * CELLS, CELL[1]), g = c.getContext('2d'); g.lineJoin = 'round'
  const paint = (stops) => { const p = g.createLinearGradient(0, 16, 0, 80); stops.forEach((s, i) => p.addColorStop(i / (stops.length - 1), s)); return p }
  g.font = 'italic 900 70px Impact, "Arial Black", "Helvetica Neue", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'
  for (const [i, s] of [...GLYPHS].entries()) { const x = (i + 0.5) * CELL[0]; g.save(); g.beginPath(); g.rect(i * CELL[0] + 1, 0, CELL[0] - 2, CELL[1]); g.clip(); g.lineWidth = 12; g.strokeStyle = '#2a1206'; g.strokeText(s, x, 50, 50); g.fillStyle = paint(['#ffd83a', '#ff9d1c', '#f0560c']); g.fillText(s, x, 50, 50); g.restore() }
  let x = (ICONS.watch + 0.5) * CELL[0]; const round = (r, color) => { g.beginPath(); g.arc(x, 54, r, 0, 7); g.fillStyle = color; g.fill() }
  g.fillStyle = '#20364f'; g.fillRect(x - 9, 12, 18, 20); round(29, '#20364f'); round(24, '#8fb6d8'); round(19, '#f6fbff'); g.lineWidth = 5; g.strokeStyle = '#20364f'; g.beginPath(); g.moveTo(x, 40); g.lineTo(x, 55); g.lineTo(x + 10, 60); g.stroke()
  x = (ICONS.crystal + 0.5) * CELL[0]; const shape = (...points) => { g.beginPath(); for (const [a, b] of points) g.lineTo(x + a, b); g.closePath() }
  shape([0, 5], [10, 28], [8, 74], [0, 91], [-8, 74], [-10, 28]); g.lineWidth = 6; g.strokeStyle = '#4b0a5c'; g.stroke(); g.fillStyle = paint(['#ff9dff', '#d92bf0', '#8f12b4']); g.fill(); shape([0, 5], [3, 30], [2, 72], [0, 91], [-8, 74], [-10, 28]); g.fillStyle = '#ffffff55'; g.fill()
  return c
}
const CODE = `struct Sign { at: vec4f, cell: vec4f }; @group(0) @binding(0) var<uniform> signs: array<Sign, ${MOST}>; @group(0) @binding(1) var t: texture_2d<f32>; @group(0) @binding(2) var s: sampler;
struct Out { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) n: u32) -> Out { let c = vec2f(f32(i & 1u), f32(i >> 1u)); let q = signs[n]; return Out(vec4f(mix(q.at.xy, q.at.zw, c), 0.0, 1.0), vec2f((q.cell.x + c.x) / ${CELLS}.0, c.y)); }
@fragment fn fs(i: Out) -> @location(0) vec4f { return textureSample(t, s, i.uv); }`
/** -> draw(encoder, view, format, w, h, each, time, taken, total): over the picture in view, w by h */
export function clock(device) {
  const image = atlas(), texture = device.createTexture({ size: [image.width, image.height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT })
  device.queue.copyExternalImageToTexture({ source: image }, { texture, premultipliedAlpha: true }, [image.width, image.height])
  const numbers = new Float32Array(MOST * 8), buffer = device.createBuffer({ size: numbers.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), module = device.createShaderModule({ code: CODE }), made = new Map()
  const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
  const kind = (format) => { let m = made.get(format); if (m) return m
    const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, primitive: { topology: 'triangle-strip' }, fragment: { module, targets: [{ format, blend: { color: over, alpha: { srcFactor: 'zero', dstFactor: 'one' } } }] } })
    m = [pipeline, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }, { binding: 1, resource: texture.createView() }, { binding: 2, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }) }] })]; made.set(format, m); return m }
  return (encoder, view, format, w, h, ...what) => {
    const all = signs(w, h, ...what).slice(0, MOST), [pipeline, group] = kind(format)
    all.forEach(([cell, x, y, a, b], i) => numbers.set([x / w * 2 - 1, 1 - y / h * 2, (x + a) / w * 2 - 1, 1 - (y + b) / h * 2, cell, 0, 0, 0], i * 8)); device.queue.writeBuffer(buffer, 0, numbers)
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }] }); pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.draw(4, all.length); pass.end()
  }
}
