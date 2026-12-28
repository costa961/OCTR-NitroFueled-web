// node files_test.mjs [seconds]: the files' request protocol (page/files.mjs) under load, by many threads, some of which end all the time;
// and what the files' worker answers: reads of every kind, by several threads, against what the files hold
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads'
import { answer, caller } from '../page/files.mjs'
const seconds = +process.argv[2] || 10
// made-up files: byte k of file f is known without having them
const SIZES = [5, (1 << 20) - 1, 1 << 20, 70_000_001, 20_000_000], byte = (f, k) => (k * 2654435761 >>> 24 ^ k >>> 13 ^ f * 37) & 255
if (isMainThread) {
  const sab = new SharedArrayBuffer(64), done = new Int32Array(new SharedArrayBuffer(256)); const me = new URL(import.meta.url)
  const server = new Worker(me, { workerData: { sab, role: 'server' } })
  const spawn = (k, short) => { const w = new Worker(me, { workerData: { sab, done, role: 'client', k, short } }); w.on('message', () => { w.terminate(); if (!over) spawn(k, short) }) }
  let over = false; for (let k = 0; k < 10; ++k) spawn(k, k >= 6)
  let last = 0, still = 0; const t = setInterval(() => { const n = Atomics.load(done, 0); if (n === last) { if (++still === 5) { const s = new Int32Array(sab); console.log('STUCK after', n, 'calls; lock', s[0], 'state', s[1]); process.exit(1) } } else still = 0; last = n }, 1000)
  const fsab = new SharedArrayBuffer(64), memory = new WebAssembly.Memory({ initial: 1200, maximum: 1200, shared: true }); let left = 4, wrong = 0
  const files = new Worker(me, { workerData: { sab: fsab, memory, role: 'files' } })
  files.on('message', (m) => { if (m === 'ready') for (let k = 0; k < 4; ++k) new Worker(me, { workerData: { sab: fsab, memory, role: 'reader', k } }).on('message', (n) => { wrong += n; if (!--left) console.log(wrong ? `WRONG: ${wrong} reads` : 'reads: fine') }) })
  setTimeout(() => { over = true; if (left || wrong) { console.log(`reads: ${left} readers never ended, ${wrong} wrong`); process.exit(1) } console.log('fine:', Atomics.load(done, 0), 'calls,', Atomics.load(done, 1), 'threads ended'); process.exit(0) }, seconds * 1000)
} else if (workerData.role === 'server') {
  setInterval(() => {}, 1e6); answer(workerData.sab, (name, [n]) => (n % 7n ? n + 1n : Promise.resolve(n + 1n)))
} else if (workerData.role === 'files') { // page/files.mjs as it is in the browser
  setInterval(() => {}, 1e6)
  const made = SIZES.map((n, f) => { const d = new Uint8Array(n); for (let k = 0; k < n; ++k) d[k] = byte(f, k); return new Blob([d]) })
  globalThis.WorkerGlobalScope = class {}; globalThis.self = { name: 'files' }; globalThis.postMessage = (m) => { if (m.ready) parentPort.postMessage('ready') }
  await import('../page/files.mjs?worker')
  self.onmessage({ data: { memory: workerData.memory, sab: workerData.sab, files: new Map(made.map((b, f) => [`Data/f${f}`, b])) } })
} else if (workerData.role === 'reader') {
  const { sab, memory, k } = workerData, call = caller(sab), m = new Uint8Array(memory.buffer), at = 1 << 16 | k * (18 << 20), to = at + 256; let wrong = 0
  const rnd = (n) => Math.floor(Math.random() * n)
  for (let round = 0; round < 24; ++round) {
    const f = rnd(SIZES.length), size = SIZES[f], name = new TextEncoder().encode(`/app0/data/F${f}\0`); m.set(name, at)
    const fd = call('open', at, 0, 0); let pos = 0 // a new handle starts there
    if (fd < 0n) ++wrong
    for (let i = 0; i < 40; ++i) {
      const given = round % 3 === 0, big = i % 20 === 19; if (given && round % 2) pos = rnd(size + 10)
      const n = 1 + rnd(big ? 17 << 20 : i % 5 ? 70_000 : 520_000), got = Number(call('read', fd, to, n, given ? pos : -1))
      const right = Math.max(0, Math.min(n, size - pos)); if (got !== right) { ++wrong; break }
      for (let j = 0; j < right; j += 1 + (right >> 12)) if (m[to + j] !== byte(f, pos + j)) { ++wrong; break }
      pos += right
    }
    call('close', fd)
  }
  parentPort.postMessage(wrong)
} else {
  const { sab, done, short } = workerData, call = caller(sab)
  for (let n = 0n; !short || n < 200n; ++n) { if (call('read', n, 0, 0, 0) !== n + 1n) { console.log('WRONG'); } Atomics.add(done, 0, 1) }
  Atomics.add(done, 1, 1); parentPort.postMessage(1)
}
