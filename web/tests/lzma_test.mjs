// node lzma_test.mjs module cases.json cases.bin        run by test_lzma.py
import fs from 'node:fs'
const [module, list, bytes] = process.argv.slice(2), { instance: { exports: x } } = await WebAssembly.instantiate(fs.readFileSync(module), {})
const cases = JSON.parse(fs.readFileSync(list)), blob = fs.readFileSync(bytes), S = 0x100000, P = 0x200000, OUT = 0x400000, IN = 0x1000000
const m = new Uint8Array(x.memory.buffer), v = new DataView(x.memory.buffer), at = () => Number(v.getBigUint64(S + 48, true)); let seed = 7, bad = 0, refused = 0
const rnd = (n) => Math.floor((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32 * n)
function begin([lc, lp, pb, dictionary], input, size) { // as LzmaDec_Init and its first five bytes leave it
  m.fill(0xAA, OUT, OUT + size + 64); m.set(input, IN); m.fill(0, IN + input.length, IN + input.length + 64); new Uint16Array(x.memory.buffer, P, 1846 + (768 << lc + lp)).fill(1024)
  ;[lc, lp, pb, dictionary].forEach((a, k) => v.setUint32(S + 4 * k, a, true)); [P, OUT, IN + 5].forEach((a, k) => v.setBigUint64(S + 16 + 8 * k, BigInt(a), true))
  v.setUint32(S + 40, 0xffffffff, true); v.setUint32(S + 44, (input[1] << 24 | input[2] << 16 | input[3] << 8 | input[4]) >>> 0, true); v.setBigUint64(S + 48, 0n, true); v.setBigUint64(S + 56, BigInt(size), true)
  ;[0, 0, 0, 1, 1, 1, 1, 0].forEach((a, k) => v.setUint32(S + 64 + 4 * k, a, true))
}
const decode = (limit, last) => x.decode(BigInt(S), BigInt(limit), BigInt(last)), wrong = (what, c) => { ++bad; console.log('WRONG', what, c.join()) }
for (const c of cases) {
  const input = blob.subarray(c[4], c[4] + c[5]), n = c[7], truth = blob.subarray(c[6], c[6] + n), end = IN + input.length + 9
  begin(c, input, n); if (decode(n, end) || Buffer.compare(m.subarray(OUT, OUT + n), truth) || m[OUT + n] !== 0xAA) wrong('whole', c)
  // a little at a time, through a round buffer no larger than the dictionary
  const size = c[3]; let done = 0; begin(c, input, size)
  while (done < n) { if (at() === size) v.setBigUint64(S + 48, 0n, true); const from = at(), to = Math.min(size, from + 1 + rnd(3000), from + n - done); if (decode(to, end) || at() !== to || Buffer.compare(m.subarray(OUT + from, OUT + to), truth.subarray(done, done + to - from))) { wrong('in steps', c); break } done += to - from }
  // damaged: whatever comes out, nothing outside the buffer is touched
  for (let k = 1; k < 6; ++k) { const d = Buffer.from(input); for (let j = 0; j < k; ++j) d[1 + rnd(d.length - 1)] = rnd(256); begin(c, d, n); refused += decode(n, IN + d.length); if (m.subarray(OUT + n, OUT + n + 64).some((b) => b !== 0xAA)) wrong('damaged', c) }
}
console.log(`${cases.length} streams, ${refused} damaged ones refused, ${bad} wrong`); process.exit(bad || !refused ? 1 : 0)
