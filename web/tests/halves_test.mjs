// node halves_test.mjs    one picture for each of two players: where the game's panels go (their places are a race's, as the game drew it)
import assert from 'node:assert/strict'
import { split } from '../page/halves.mjs'
import { shaped } from '../page/settings.mjs'
const h = split(), at = (...panel) => h.panel(panel).map(([by, to, low, high]) => [low, high, ...[panel[0], panel[2]].map((x) => +(x * by + to).toFixed(3))])
assert.deepEqual(h.region(0), h.region(1)); assert.deepEqual(at(-1, -1, 1, 1), [[-1, 1, -0.5, 0.5]]); assert.equal(h.beside(), null) // one picture: its middle, for both
h.next(2); assert.deepEqual([h.region(0), h.region(1)], [[0, 0.5], [0.5, 0.5]])
assert.equal(h.beside(), null) // before any panel it is the scene
const inside = (r) => r.every(([low, high, l, x]) => l >= low - 0.02 && x <= high + 0.02)
for (const [panel, half] of [[[-0.95, -1.01, -0.82, -0.71], -1], [[-0.15, 0.76, -0.09, 0.86], -1], [[-0.3, -0.9, -0.09, -0.81], -1], [[0.08, -1, 0.15, -0.72], 1], [[0.07, -0.7, 0.1, -0.65], 1], [[0.85, 0.73, 0.91, 0.86], 1]]) {
  const r = at(...panel); assert.equal(r.length, 1, `${panel}`); assert.equal(Math.sign(r[0][2]), half, `${panel}`); assert.ok(inside(r), `${panel}`) }
const map = at(-0.33, -0.37, 0.08, 0.37), racer = at(0.02, 0.1, 0.07, 0.19); assert.equal(map.length, 2); assert.equal(racer.length, 2) // both see the map, and who is where on it
assert.ok(racer[0][3] < 0 && racer[1][2] > 0); assert.equal(+(map[0][3] - racer[0][3]).toFixed(3), +(map[1][3] - racer[1][3]).toFixed(3))
assert.deepEqual(at(0, -2, 0, 2), []); assert.equal(h.beside().length, 2)
at(-1, -1.02, 1, -0.77); h.next(2); assert.deepEqual(at(0.29, -0.24, 0.73, 0.01), [[-1, 0, -0.355, -0.135], [0, 1, 0.645, 0.865]]) // a menu is for both
h.next(2); h.next(2); assert.equal(at(0.29, -0.24, 0.73, 0.01).length, 1); h.next(4); assert.deepEqual(h.region(1), [0, 1])
const s = shaped({ each: true, picture: '1080', shape: '4:3' }, { options: { picture: [1, 2, 3], coop: [1] } }); assert.equal(s.size[0], 2 * s.shown[0]); assert.equal(s.size[1], s.shown[1]); assert.ok(Math.abs(s.shown[0] / s.shown[1] - 16 / 9) < 0.02)
console.log('halves: all good')
