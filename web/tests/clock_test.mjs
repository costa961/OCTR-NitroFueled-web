// node clock_test.mjs    the time and the count of a crystal challenge for two: what is written, and where
import assert from 'node:assert/strict'
import { written, signs } from '../page/clock.mjs'
assert.equal(written(7108), '1:11:08'); assert.equal(written(5323), '0:53:23'); assert.equal(written(0), '0:00:00')
for (const [w, h, each] of [[1112, 832, false], [1280, 720, false], [2560, 720, true]]) {
  const all = signs(w, h, each, 7108, 3, 20), inside = (from, to) => all.filter(([, x, y, a, b]) => x >= from && x + a <= to && y >= 0 && y + b <= h / 2)
  const first = inside(0, w / 2), second = inside(w / 2, w); assert.equal(first.length + second.length, all.length, `${w}x${h}`) // none across the middle
  assert.equal(second.length, 8); assert.equal(first.length, 8 + 1 + 1 + 2 + 3) // the watch and the time in both; the crystal, x, 03 and /20 in the first
  const end = Math.max(...first.slice(0).filter(([cell]) => cell < 11).slice(0, 7).map(([, x, , a]) => x + a)), crystal = first.find(([cell]) => cell === 14); assert.ok(crystal[1] > end - 0.02 * h, `${w}x${h}: ${end} ${crystal[1]}`)
  const relic = signs(w, h, each, 7108, 0, 0); assert.equal(relic.length, 16); assert.ok(relic.every(([, , y, , b]) => y >= 0 && y + b < (h - Math.min(h, w * 9 / 16)) / 2 + Math.min(h, w * 9 / 16) * 0.13)) // no count, and above the time to beat
  assert.ok(second.every(([, x, , a]) => x + a < w / 2 + 0.38 * (each ? h : Math.min(h, w * 9 / 16)))) // clear of the game's own count
}
assert.equal(signs(1280, 720, false, 9000, 123, 200).length <= 40, true)
console.log('clock: all good')
