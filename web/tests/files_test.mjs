// node files_test.mjs [seconds]: the files' request protocol (page/files.mjs) under load, by many threads, some of which end all the time
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads'
import { answer, caller } from '../page/files.mjs'
const seconds = +process.argv[2] || 10
if (isMainThread) {
  const sab = new SharedArrayBuffer(64), done = new Int32Array(new SharedArrayBuffer(256)); const me = new URL(import.meta.url)
  const server = new Worker(me, { workerData: { sab, role: 'server' } })
  const spawn = (k, short) => { const w = new Worker(me, { workerData: { sab, done, role: 'client', k, short } }); w.on('message', () => { w.terminate(); if (!over) spawn(k, short) }) }
  let over = false; for (let k = 0; k < 10; ++k) spawn(k, k >= 6)
  let last = 0, still = 0; const t = setInterval(() => { const n = Atomics.load(done, 0); if (n === last) { if (++still === 5) { const s = new Int32Array(sab); console.log('STUCK after', n, 'calls; lock', s[0], 'state', s[1]); process.exit(1) } } else still = 0; last = n }, 1000)
  setTimeout(() => { over = true; console.log('fine:', Atomics.load(done, 0), 'calls,', Atomics.load(done, 1), 'threads ended'); process.exit(0) }, seconds * 1000)
} else if (workerData.role === 'server') {
  setInterval(() => {}, 1e6); answer(workerData.sab, (name, [n]) => n + 1n)
} else {
  const { sab, done, short } = workerData, call = caller(sab)
  for (let n = 0n; !short || n < 200n; ++n) { if (call('read', n, 0, 0, 0) !== n + 1n) { console.log('WRONG'); } Atomics.add(done, 0, 1) }
  Atomics.add(done, 1, 1); parentPort.postMessage(1)
}
