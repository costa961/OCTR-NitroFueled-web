// node settings_test.mjs    the numbers the page gives the program: the shape of the picture and the frame rate
import assert from 'node:assert/strict'
import { shaped, numbers, SHAPES } from '../page/settings.mjs'
import { program } from '../page/shaders.mjs'
const made = { title: 'CUSA14876', options: { picture: [1, 2, 3] } }, of = (w, h) => ({ width: w, height: h }), s = { shape: 'auto', picture: '1080', language: 'en', rate: 60, blur: true }
globalThis.screen = of(1600, 1200); globalThis.devicePixelRatio = 1
for (const [w, h] of [[1920, 1080], [1366, 768], [3840, 2160]]) assert.equal(shaped(s, made, of(w, h), 1), null)
assert.deepEqual(shaped(s, made), { size: [1600, 1200], view: [1, 0.75] })
assert.equal(shaped({ ...s, shape: '16:9' }, made), null)
assert.equal(shaped(s, { options: { picture: [1, 2] } }), null) // made before there were shapes
for (const shape of Object.keys(SHAPES)) for (const picture of ['720', '900', '1080', '1440', '1620']) {
  const x = shaped({ ...s, shape, picture }, made); if (!x) continue
  assert.ok(x.size.every((n) => n % 8 === 0 && n >= 480 && n < 8192)); assert.equal(Math.max(...x.view), 1)
  assert.ok(Math.abs(x.size[0] / x.size[1] * x.view[0] / x.view[1] / (16 / 9) - 1) < 0.02, `${shape} ${picture}`) // the panels stay 16:9
}
const n = numbers(s, made), f = new Float32Array(n.buffer)
assert.deepEqual([n[1], n[5], n[7], n[8], n[9]], [1, 3, 1600, 1200, 1]); assert.deepEqual([...f.slice(12)], [1, 0.75, 1, 1]); assert.equal(f[6], 1)
assert.deepEqual([60, 30, 0].map((rate) => numbers({ ...s, rate }, made)[1]), [1, 2, 0])
assert.deepEqual([...numbers({ ...s, shape: '16:9' }, made).slice(5)], Array(11).fill(0))
const gui = (name) => program({ name, kind: 'vs', textures: {}, samplers: {}, ops: [], inputs: [], code: () => 'x;\no.pos = vec4f(1.0);\nreturn o;' }, { view: [1, 0.75] })
assert.match(gui('GuiStandard_1_vs'), /o\.pos = panel\(vec4f\(1\.0\)\);/); assert.doesNotMatch(gui('Standard_1_vs'), /panel/)
console.log('settings: all good')
