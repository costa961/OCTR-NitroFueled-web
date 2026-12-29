// node web/tests/net_test.mjs: the worker between the program's sockets and the WebSocket (web/page/net.mjs), on a made-up memory
import assert from 'node:assert/strict'
import { wires } from '../page/net.mjs'

const RING = 1 << 18, AT = 1024, SOCKETS = 4096, ASKED = 16384, NEWS = 32768, OUT = 1 << 20, RINGS = 1 << 21
const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true }), b = memory.buffer, u8 = new Uint8Array(b), i32 = new Int32Array(b), u64 = new BigUint64Array(b)
u64[(AT + 32) / 8] = BigInt(OUT); u64[(AT + 40) / 8] = BigInt(SOCKETS); u64[(AT + 48) / 8] = BigInt(ASKED); u64[(AT + 88) / 8] = BigInt(NEWS)
const w = wires(memory, AT), at = (k, field) => (SOCKETS + 64 * k) / 4 + field, STATE = 3, WRITTEN = 6, READ = 7, STUCK = 8
const socket = (k, stream) => { i32.fill(0, at(k, 0), at(k, 16)); i32[at(k, 0)] = 1; i32[at(k, 1)] = 5 << 8 | k; i32[at(k, 2)] = stream; i32[at(k, STATE)] = 1; u64[(SOCKETS + 64 * k + 56) / 8] = BigInt(RINGS + RING * k); return 5 << 8 | k }
const take = (k, most) => { const have = (i32[at(k, WRITTEN)] - i32[at(k, READ)]) >>> 0, n = Math.min(have, most), r = i32[at(k, READ)] >>> 0, out = new Uint8Array(n); for (let i = 0; i < n; ++i) out[i] = u8[RINGS + RING * k + ((r + i) & (RING - 1))]; i32[at(k, READ)] = (r + n) | 0; return out }
const [HELLO, CONNECTED, DATA, ENDED, BOUND, DATAGRAM, ANSWER] = [0, 1, 2, 3, 4, 5, 6], [OPEN, CLOSED, REFUSED] = [2, 3, 4]

// a stream faster than its reader: nothing lost, in order, and the end only after the last byte; counters pass 2^32
const s = socket(0, 1); i32[at(0, WRITTEN)] = i32[at(0, READ)] = -100000
w.came(CONNECTED, s, Uint8Array.of(1)); assert.equal(i32[at(0, STATE)], OPEN)
const sent = new Uint8Array(1500000).map((_, i) => (i * 31 + (i >> 8)) & 255), got = []
for (let i = 0; i < sent.length; i += 65536) w.came(DATA, s, sent.subarray(i, i + 65536))
w.came(ENDED, s, new Uint8Array()); assert.equal(i32[at(0, STUCK)], 1)
for (let n = 0; n < 1000; ++n) { const x = take(0, 7777 + n); if (!x.length) break; assert.ok(got.length === 0 || i32[at(0, STATE)] === OPEN || !i32[at(0, STUCK)]); got.push(x); if (i32[at(0, STUCK)]) w.goOn(s) }
assert.deepEqual(Buffer.concat(got), Buffer.from(sent)); assert.equal(i32[at(0, STATE)], CLOSED); console.log('stream: whole and in order')

// datagrams keep their edges and their sender; without room the new one is lost, not the old ones
const d = socket(1, 0); w.came(BOUND, d, Uint8Array.of(127, 0, 0, 1, 12, 2)); assert.equal(i32[at(1, STATE)], OPEN)
const one = Uint8Array.of(10, 0, 0, 9, 1, 2, 7, 7, 7); w.came(DATAGRAM, d, one)
let x = take(1, 15); assert.deepEqual([...x], [3, 0, 0, 0, 10, 0, 0, 9, 1, 2, 0, 0, 7, 7, 7])
for (let i = 0; i < 400; ++i) w.came(DATAGRAM, d, new Uint8Array(1006).fill(i & 255))
const kept = (i32[at(1, WRITTEN)] - i32[at(1, READ)]) / 1012; assert.equal(kept, Math.floor(RING / 1012)); assert.equal(take(1, 1012)[12], 0); console.log('datagrams: whole, the late ones lost')

// a socket that was closed and used again hears nothing of the old one
i32[at(1, 1)] = 9 << 8 | 1; const before = i32[at(1, WRITTEN)]; w.came(DATAGRAM, d, one); w.goOn(d); assert.equal(i32[at(1, WRITTEN)], before); console.log('an old socket\'s message: dropped')

// answers only to who still waits
const q = ASKED + 288 * 3, a = new Int32Array(b, q, 6); u64[(q + 24) / 8] = BigInt(RINGS + RING * 5); a[1] = 0x102
const answer = (round, text) => { const t = new TextEncoder().encode(text), m = new Uint8Array(6 + t.length); new DataView(m.buffer).setInt32(0, round, true); new DataView(m.buffer).setUint16(4, 200, true); m.set(t, 6); return m }
w.came(ANSWER, 3, answer(0x202, 'late')); assert.equal(a[1], 0x102); w.came(ANSWER, 3, answer(0x102, '{}')); assert.deepEqual([a[1], a[2], a[3]], [1, 200, 2]); console.log('answers: only the one awaited')

// news wait for the program; when it does not look they are not piled up
for (let i = 0; i < 20; ++i) w.news(2, { name: `P${i}`, account: '1810000007' })
const name = (k) => new TextDecoder().decode(u8.slice(NEWS + 40 * k + 16, NEWS + 40 * k + 32)).replace(/\0+$/, '')
assert.equal(name(0), 'P0'); assert.equal(name(15), 'P15'); assert.equal(u64[(NEWS + 8) / 8], 1810000007n); i32[NEWS / 4] = 0; w.news(1, { name: 'New', account: '1' }); assert.equal(name(0), 'New'); console.log('news: kept in order')

// the line goes: whoever waits is refused, whoever was open is closed
const y = socket(2, 1); socket(3, 1); w.came(CONNECTED, y, Uint8Array.of(1)); i32[at(3, 2)] = 0; w.lost(); assert.equal(i32[at(2, STATE)], CLOSED); assert.equal(i32[at(3, STATE)], REFUSED)
w.signIn({ ip: [10, 0, 0, 2], server: [10, 0, 0, 3], account: '1810000001', name: 'Crash' }); assert.equal(Atomics.load(i32, AT / 4), 1); assert.equal(u64[(AT + 24) / 8], 1810000001n); console.log('the line lost, and back')

// what the program tells, across the end of the ring
const start = OUT + 0, ring = 1 << 20, told = []; let wr = ring - 5; i32[AT / 4 + 1] = wr; i32[AT / 4 + 2] = wr
const put = (bytes) => { for (const v of bytes) u8[start + (wr++ & (ring - 1))] = v }
w.each((...m) => told.push(m)); for (const [what, id, n] of [[1, 7, 8], [2, 7, 5000]]) { put(new Uint8Array(Uint32Array.of(n, what, id).buffer)); put(new Uint8Array(n).fill(what)) }
Atomics.store(i32, AT / 4 + 1, wr); Atomics.notify(i32, AT / 4 + 1); await new Promise((r) => setTimeout(r, 50))
assert.deepEqual(told.map(([what, id, m]) => [what, id, m.length, m.at(-1)]), [[1, 7, 8, 1], [2, 7, 5000, 2]]); console.log('from the program: whole'); process.exit()
