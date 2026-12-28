// What a page keeps of a game that is on a far server (web/page/kept.mjs), with a pretended browser storage and server.
//   node web/tests/kept_test.mjs
import assert from 'node:assert'
const MB = 1 << 20, disk = new Map(); let room = Infinity
const used = () => [...disk.values()].reduce((s, f) => s + f.d.length, 0)
const raw = (v) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength) // a disk takes the bytes of any numbers
const file = (name) => ({
  async createSyncAccessHandle() {
    const f = disk.get(name); if (f.held) throw new Error('held'); f.held = true
    return { read(v, { at }) { const to = raw(v), d = f.d.subarray(at, at + to.length); to.set(d); return d.length }, truncate(n) { f.d = f.d.slice(0, n) }, flush() {}, close() { f.held = false },
      write(v, { at }) { const d = raw(v); if (at + d.length > f.d.length) { if (used() + at + d.length - f.d.length > room) throw new Error('quota'); const n = new Uint8Array(at + d.length); n.set(f.d); f.d = n } f.d.set(d, at); return d.length } }
  },
  async getFile() { return { arrayBuffer: async () => disk.get(name).d.slice().buffer } },
})
const dir = { async getFileHandle(name, { create } = {}) { if (!disk.has(name)) { if (!create) throw new Error('none'); disk.set(name, { d: new Uint8Array(0) }) } return file(name) } }
Object.defineProperty(globalThis, 'navigator', { value: { storage: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) } }, configurable: true })
const make = (n, salt) => Uint8Array.from({ length: n }, (_, k) => (k * 31 + (k >> 9) + salt) & 255)
const server = { 'a/One.pak': make(5 * MB + 123, 1), 'two.bin': make(700, 2), 'big.pak': make(20 * MB, 3), empty: new Uint8Array(0) }; let asked = 0, bad = 0
globalThis.fetch = async (url, { headers }) => {
  asked++; if (bad) { bad--; throw new TypeError('Failed to fetch') }
  const [, a, b] = /bytes=(\d+)-(\d+)/.exec(headers.Range), d = server[decodeURIComponent(url.slice(6))].slice(+a, +b + 1); return { status: 206, arrayBuffer: async () => d.buffer }
}
const { keeper, here } = await import('../page/kept.mjs')
const sizes = Object.fromEntries(Object.entries(server).map(([n, d]) => [n, d.length])), times = Object.fromEntries(Object.keys(server).map((n) => [n, 100])), f = (name) => ({ name, size: sizes[name] })
const same = async (k, name, a, b) => assert.ok(Buffer.from(await k.bytes(f(name), a, b)).equals(Buffer.from(server[name].slice(a, b))), `${name} ${a}-${b}`)
let k = await keeper(times)
await same(k, 'a/One.pak', 10, 20); assert.equal(asked, 1); await same(k, 'a/One.pak', 500, MB); assert.equal(asked, 1) // the piece is here
await same(k, 'a/One.pak', MB - 5, 5 * MB + 123); await same(k, 'two.bin', 0, 700); await same(k, 'big.pak', 3 * MB + 7, 19 * MB); bad = 2; await same(k, 'big.pak', 0, 9)
await Promise.all(Array.from({ length: 40 }, (_, n) => same(k, 'big.pak', n * 400000, n * 400000 + 700000)))
k.close(); const had = await here(sizes, times); assert.equal(had, 5 * MB + 123 + 700 + 19 * MB)
asked = 0; k = await keeper(times); await same(k, 'big.pak', 5, 19 * MB); assert.equal(asked, 0); k.close() // the next time: nothing from the server
server['two.bin'] = make(700, 9); times['two.bin'] = 101; k = await keeper(times); await same(k, 'two.bin', 0, 700); assert.equal(asked, 1); k.close() // changed there
{ const other = await keeper(times); await same(other, 'two.bin', 0, 9); const k2 = await keeper(times); await same(k2, 'two.bin', 3, 99); other.close(); k2.close() } // two tabs
disk.clear(); k = await keeper(times); let came = 0; await k.fill(Object.keys(sizes).map(f), (n) => { came += n }, () => false); k.close(); const all = Object.values(sizes).reduce((a, b) => a + b); assert.equal(came, all); assert.equal(await here(sizes, times), all)
disk.clear(); k = await keeper(times); await same(k, 'big.pak', 20 * MB - 9, 20 * MB); await same(k, 'big.pak', 2 * MB, 4 * MB); k.close(); assert.equal(disk.get('big.pak').d.length, 3 * MB) // the disk of what came, no more
disk.clear(); room = 3 * MB; k = await keeper(times); await same(k, 'big.pak', 0, 9 * MB); await same(k, 'a/One.pak', 0, 5 * MB); k.close(); room = Infinity // a full disk: it still plays
disk.clear(); k = await keeper(times); let n = 0; await k.fill(Object.keys(sizes).map(f), () => { n++ }, () => n > 0); k.close(); const some = await here(sizes, times); assert.ok(some > 0 && some < all) // stopped, then gone on with
k = await keeper(times); await k.fill(Object.keys(sizes).map(f), () => {}, () => false); k.close(); assert.equal(await here(sizes, times), all)
console.log('kept: all good')
