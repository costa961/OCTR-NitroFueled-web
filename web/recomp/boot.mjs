// node boot.mjs folder seconds root...      runs folder/boot.wasm; /app0 is the first root that has the file
// The main thread only starts workers and prints: every thread of the program is a worker on one shared memory.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'
import { randomFillSync } from 'node:crypto'

const IMAGE = 0x20000000
if (isMainThread) {
  const [folder, seconds, ...roots] = process.argv.slice(2)
  const memory = new WebAssembly.Memory({ initial: 0x6000n, maximum: 0x20000n, shared: true, address: 'i64' })
  const module = await WebAssembly.compile(fs.readFileSync(path.join(folder, 'boot.wasm')))
  const image = fs.readFileSync(path.join(folder, 'image.bin'))
  const files = new SharedArrayBuffer(8), user = path.resolve(folder, 'user')
  fs.mkdirSync(user, { recursive: true })
  const finish = (code) => { console.log(`-- ${((performance.now() - start) / 1000).toFixed(1)} s, memory ${(memory.buffer.byteLength / 2 ** 30).toFixed(2)} GiB`); process.exit(code) }
  const start = performance.now()
  const run = (thread) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { memory, module, thread, roots, user, files, origin: start + performance.timeOrigin }, resourceLimits: { stackSizeMb: 16 } })
    w.on('message', (m) => {
      if (m.spawn) run(m.spawn)
      if (m.log) console.log(m.log)
      if (m.image) { new Uint8Array(memory.buffer).set(image, IMAGE); w.postMessage('go') }
      if (m.stop) { console.log(m.stop); setTimeout(() => finish(3), 50) }
    })
    w.on('error', (e) => { console.log('worker failed:', e); finish(4) })
  }
  run(0n)
  setTimeout(() => { console.log('-- time is up; asking where the threads are'); const w = new Worker(new URL(import.meta.url), { workerData: { memory, module, thread: -1n, roots, user, files, origin: 0 } }); w.on('message', (m) => m.log && console.log(m.log)); w.on('exit', () => finish(0)) }, seconds * 1000)
} else {
  const { memory, module, thread, roots, user, origin } = workerData
  let bytes = new Uint8Array(memory.buffer)
  const view = () => (bytes.length === memory.buffer.byteLength ? bytes : (bytes = new Uint8Array(memory.buffer)))
  const text = (p) => { const b = view(); let e = Number(p); const s = e; while (b[e]) ++e; return Buffer.from(b.slice(s, e)).toString() }
  const format = (f, args) => text(f).replace(/%([xds])/g, (_, k) => { const v = args.shift(); return k === 's' ? text(v) : k === 'd' ? BigInt.asIntN(64, v).toString() : '0x' + v.toString(16) })
  const errno = (e) => -({ ENOENT: 2, EIO: 5, EBADF: 9, EACCES: 13, EEXIST: 17, ENOTDIR: 20, EISDIR: 21, EINVAL: 22, EROFS: 30, ENOTEMPTY: 66 }[e.code] ?? 5)
  class Stop extends Error {}
  class Leave extends Error {}
  const real = (guest, writing) => {
    const g = path.posix.normalize(guest)
    if (g.startsWith('/app0')) {
      if (writing) throw Object.assign(new Error(), { code: 'EROFS' })
      const found = roots.map((r) => path.join(r, g.slice(5))).find((f) => fs.existsSync(f))
      if (!found) throw Object.assign(new Error(), { code: 'ENOENT' })
      return found
    }
    return path.join(user, g.replace(/[:*?"<>|]/g, '_'))
  }
  const attempt = (f) => { try { return f() } catch (e) { if (!e.code) throw e; return errno(e) } }
  const say = (log) => parentPort.postMessage({ log })
  const at = (p, n) => { view(); return new Uint8Array(memory.buffer, Number(p), Number(n)) }
  const env = {
    memory, sin: Math.sin, cos: Math.cos, pow: Math.pow, log2: Math.log2,
    log: (f, ...a) => say(format(f, a)),
    stop: (f, ...a) => { throw new Stop(format(f, a)) },
    spawn: (t) => parentPort.postMessage({ spawn: t }),
    leave: () => { throw new Leave() },
    pause: () => { for (let i = 0; i < 20; ++i) Atomics.pause?.() },
    now: (wall) => (performance.timeOrigin + performance.now() - (wall ? 0 : origin)) * 1e6,
    random: (p, n) => { const b = Buffer.alloc(Number(n)); randomFillSync(b); at(p, n).set(b) },
    open: (p, flags, mode) => attempt(() => {
      const guest = text(p), w = (flags & 3) !== 0
      let host
      try { host = real(guest, w) } catch (e) { say(`open ${guest}: not found`); throw e }
      let f = [fs.constants.O_RDONLY, fs.constants.O_WRONLY, fs.constants.O_RDWR][flags & 3]
      if (flags & 0x200) { f |= fs.constants.O_CREAT; fs.mkdirSync(path.dirname(host), { recursive: true }) }
      if (flags & 0x400) f |= fs.constants.O_TRUNC
      if (flags & 0x800) f |= fs.constants.O_EXCL
      const fd = fs.openSync(host, f, 0o644)
      say(`open ${guest} -> ${fd}`)
      return fd
    }),
    close: (fd) => attempt(() => { fs.closeSync(fd); return 0 }),
    read: (fd, p, n, o) => BigInt(attempt(() => { const b = Buffer.allocUnsafe(Number(n)); const r = fs.readSync(fd, b, 0, b.length, o < 0n ? null : Number(o)); at(p, r).set(b.subarray(0, r)); return r })),
    write: (fd, p, n, o) => BigInt(attempt(() => {
      const b = Buffer.from(at(p, n).slice())
      if (fd === 1 || fd === 2) { say('program: ' + b.toString().trimEnd()); return b.length }
      return fs.writeSync(fd, b, 0, b.length, o < 0n ? null : Number(o))
    })),
    path: (what, p, q, n) => attempt(() => {
      if (what === 5) { fs.ftruncateSync(Number(q), Number(n)); return 0 }
      const f = real(text(p), true)
      if (what === 0) fs.mkdirSync(f)
      else if (what === 1) fs.rmdirSync(f)
      else if (what === 2) fs.unlinkSync(f)
      else if (what === 3) fs.renameSync(f, real(text(q), true))
      else if (what === 4) fs.truncateSync(f, Number(n))
      else fs.mkdirSync(f, { recursive: true })
      return 0
    }),
    list: (p, o, n) => BigInt(attempt(() => {
      const g = path.posix.normalize(text(p)), all = new Map()
      const folders = g.startsWith('/app0') ? roots.map((r) => path.join(r, g.slice(5))).reverse() : [real(g, false)]
      for (const f of folders) if (fs.existsSync(f)) for (const e of fs.readdirSync(f, { withFileTypes: true })) all.set(e.name, e.isDirectory())
      const b = Buffer.from([...all].sort().map(([name, d]) => (d ? 'd' : 'f') + name + '\0').join(''))
      if (b.length > Number(n)) throw new Stop(`folder ${g} has too many entries`)
      at(o, b.length).set(b)
      return b.length
    })),
    stat: (p, fd, o) => attempt(() => {
      const s = fd >= 0 ? fs.fstatSync(fd) : fs.statSync(real(text(p), false))
      new Float64Array(memory.buffer, Number(o), 3).set([s.isDirectory() ? 1 : 0, s.size, s.mtimeMs / 1000]); return 0
    }),
  }
  const { exports: x } = await WebAssembly.instantiate(module, { env })
  const scratch = 0x03f00000n // the host stack of a worker that is not a thread of the program
  if (thread === -1n) { x.__stack_pointer.value = scratch; x.threads() } else {
    let t = thread
    try {
      if (!t) {
        parentPort.postMessage({ image: 1 })
        await new Promise((r) => parentPort.once('message', r))
        parentPort.unref()
        x.__stack_pointer.value = scratch
        t = x.init()
      }
      x.__stack_pointer.value = x.thread_stack(t)
      try { thread ? x.thread_run(t) : x.main_run(t) } catch (e) { if (!(e instanceof Leave)) throw e }
      x.__stack_pointer.value = x.thread_stack(t)
      const gone = x.thread_end(t) // from here its stacks may serve another thread
      Atomics.store(new Int32Array(memory.buffer, Number(gone), 1), 0, 1)
    } catch (e) {
      const where = (e.stack.match(/F_[0-9a-f]+/g) ?? []).slice(0, 12).map((s) => '+' + s.slice(2)).join(' < ')
      if (t) { try { x.__stack_pointer.value = scratch; x.threads() } catch { /* the report itself failed */ } }
      parentPort.postMessage({ stop: `STOP: ${e instanceof Stop ? e.message : e}\n  in ${where || e.stack}` })
      setInterval(() => {}, 1e6) // the main thread ends the process
    }
  }
}
