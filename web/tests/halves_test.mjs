// node halves_test.mjs    one picture for each of two players: where the game's panels go (their places are a race's, as the game drew it)
import assert from 'node:assert/strict'
import { split, letters } from '../page/halves.mjs'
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
for (const panel of [[-0.07, 0.75, -0.04, 0.85], [-0.017, 0.74, 0.094, 0.88], [0.1, 0.76, 0.18, 0.86]]) assert.deepEqual(h.panel(panel, true).map(([by, to]) => [by, to]), [[0.5, -0.5], [0.5, 0.5]]) // the crates of a relic race: whole in both
assert.deepEqual(h.panel([-0.33, -0.37, 0.08, 0.37], true), h.panel([-0.33, -0.37, 0.08, 0.37])); assert.deepEqual(h.beside(true).map(([by, to]) => [by, to]), [[1, -0.5], [1, 0.5]])
assert.deepEqual(at(0, -2, 0, 2), []); assert.equal(h.beside().length, 2)
at(-1, -1.02, 1, -0.77); h.next(2); assert.deepEqual(at(0.29, -0.24, 0.73, 0.01), [[-1, 0, -0.355, -0.135], [0, 1, 0.645, 0.865]]) // a menu is for both
h.next(2); h.next(2); assert.equal(at(0.29, -0.24, 0.73, 0.01).length, 1); h.next(4); assert.deepEqual(h.region(1), [0, 1])
h.next(2); at(-0.95, -1.01, -0.82, -0.71); h.film(); assert.deepEqual(h.region(0), [0.25, 0.5]); assert.deepEqual(h.region(1), [0.25, 0.5]); assert.deepEqual(at(0.65, -0.9, 0.94, -0.8), [[-1, 1, 0.325, 0.47]]); assert.equal(h.beside(), null) // a film: whole, for both
h.next(2); assert.deepEqual(h.region(1), [0.5, 0.5]) // and no longer than it lasts
const s = shaped({ each: true, picture: '1080', shape: '4:3' }, { options: { picture: [1, 2, 3], coop: [1] } }); assert.equal(s.size[0], 2 * s.shown[0]); assert.equal(s.size[1], s.shown[1]); assert.ok(Math.abs(s.shown[0] / s.shown[1] - 16 / 9) < 0.02)
h.next(2); at(-0.25, -0.3, 0.25, 0.3); assert.equal(at(0.09, 0, 0.14, 0.09).length, 2) // on a wider map too
// a battle: the arrows and names over the karts are drawn first, each player's before the rest of theirs; its time last, for both
h.next(2); const seen = (places) => places.map(([by, to, low, , , from, many]) => [low, +(to / (1 - by)).toFixed(3), from, many]) // which half, round which point, which squares
assert.deepEqual(seen(h.panel([-0.523, 0.058, -0.479, 0.085])), [[-1, -0.501, 0, 1]])
const arrows = [[-0.9, 0, -0.88, 0.06], [-0.5, 0, -0.48, 0.06], [-0.49, 0.01, -0.47, 0.07], [0.01, 0, 0.03, 0.06]]
assert.deepEqual(seen(h.panel([-0.9, 0, 0.03, 0.07], false, () => arrows)), [[-1, -0.89, 0, 1], [-1, -0.485, 1, 2], [-1, 0.02, 3, 1]]) // player 1's: the last is out of their picture
assert.equal(at(-0.93, -0.91, -0.81, -0.7)[0][0], -1); assert.deepEqual(seen(h.panel([-0.01, 0, 0.9, 0.06], false, () => [[-0.01, 0, 0.01, 0.06], [0.88, 0, 0.9, 0.06]])), [[0, 0, 0, 1], [0, 0.89, 1, 1]])
at(0.07, -0.91, 0.19, -0.7); for (const panel of [[-0.153, 0.517, -0.081, 0.681], [-0.123, 0.545, -0.108, 0.599], [-0.076, 0.523, 0.114, 0.637]]) { const r = at(...panel); assert.equal(r.length, 2); assert.ok(inside(r), `${panel}`) }
// the track's name as a race begins: whole, in both, with what is written on it
h.next(2); const name = [[-1.22, -0.85, -0.15, -0.62], [-0.9, -0.8, -0.5, -0.7]]; at(...name[0]); for (const panel of name) assert.deepEqual(h.panel(panel).map(([by, to]) => [by, to]), [[0.5, -0.5], [0.5, 0.5]])
h.next(2); assert.equal(h.panel(name[1]).length, 2); h.next(2); assert.equal(h.panel(name[1]).length, 1)
// the letters of a CTR challenge, where the game puts C, T and R: in 16:9, in 4:3 and in a picture for each
for (const [low, high] of [[0.677, 0.908], [0.508, 0.681]]) { const to = [[-0.489, -0.359], [-0.395, -0.265], [-0.298, -0.168]].map(([l, r]) => { const [[by, x, , , up]] = letters([l, low, r, high], false); return [l * by + x, r * by + x, low + up] })
  assert.ok(Math.abs(to[0][0] + to[2][1]) < 0.02); assert.ok(to.every(([, , y]) => y < low - 0.1 && y > 0.25)) } // in the middle, lower
const both = [-0.245, -0.149].map((l) => letters([l, 0.677, l + 0.066, 0.908], true)); assert.ok(both.every((b) => b.length === 2)); assert.ok(both[0][0][1] - 0.245 > -0.6 && both[1][0][1] - 0.083 < -0.4) // each in the middle of their own
assert.equal(letters([0.4, 0.5, 0.5, 0.6], false), null); assert.equal(letters(null, true), null)
console.log('halves: all good')
