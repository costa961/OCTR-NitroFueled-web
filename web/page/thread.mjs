// One thread of the program: a worker on the shared memory. The browser's side of web/recomp/boot.mjs.
import { caller } from './files.mjs'
class Stop extends Error {}
class Leave extends Error {}
self.onmessage = async ({ data: { memory, module, thread, sab, origin } }) => {
  let u8 = new Uint8Array(memory.buffer)
  const text = (p) => { if (u8.buffer !== memory.buffer) u8 = new Uint8Array(memory.buffer); let e = Number(p); const s = e; while (u8[e]) ++e; return new TextDecoder().decode(u8.slice(s, e)) }
  const format = (f, args) => text(f).replace(/%([xds])/g, (_, k) => { const v = args.shift(); return k === 's' ? text(v) : k === 'd' ? BigInt.asIntN(64, v).toString() : '0x' + BigInt.asUintN(64, v).toString(16) })
  const files = caller(sab), say = (log) => postMessage({ log })
  const env = {
    memory, sin: Math.sin, cos: Math.cos, pow: Math.pow, log2: Math.log2,
    log: (f, ...a) => say(format(f, a)),
    stop: (f, ...a) => { throw new Stop(format(f, a)) },
    spawn: (t) => postMessage({ spawn: t }),
    leave: () => { throw new Leave() },
    pause: () => { for (let i = 0; i < 20; ++i) Atomics.pause?.() },
    now: (wall) => (performance.timeOrigin + performance.now() - (wall ? 0 : origin)) * 1e6,
    random: (p, n) => { const b = crypto.getRandomValues(new Uint8Array(Number(n))); new Uint8Array(memory.buffer).set(b, Number(p)) },
    open: (p, flags, mode) => Number(files('open', p, flags, mode)),
    close: (fd) => Number(files('close', fd)),
    read: (fd, p, n, o) => files('read', fd, p, n, o),
    write: (fd, p, n, o) => files('write', fd, p, n, o),
    path: (what, p, q, n) => Number(files('path', what, p, q, n)),
    list: (p, o, n) => files('list', p, o, n),
    stat: (p, fd, o) => Number(files('stat', p, fd, o)),
  }
  const { exports: x } = await WebAssembly.instantiate(module, { env }), scratch = 0x03f00000n
  if (thread === -1n) { x.__stack_pointer.value = scratch; x.threads(); postMessage({ end: true }); return }
  let t = thread
  try {
    if (!t) { x.__stack_pointer.value = scratch; t = x.init() }
    x.__stack_pointer.value = x.thread_stack(t)
    try { thread ? x.thread_run(t) : x.main_run(t) } catch (e) { if (!(e instanceof Leave)) throw e }
    x.__stack_pointer.value = x.thread_stack(t)
    const gone = x.thread_end(t)
    Atomics.store(new Int32Array(memory.buffer, Number(gone), 1), 0, 1)
    postMessage({ end: true })
  } catch (e) {
    const where = (e.stack?.match(/F_[0-9a-f]+/g) ?? []).slice(0, 12).map((s) => '+' + s.slice(2)).join(' < ')
    postMessage({ stop: `STOP: ${e instanceof Stop ? e.message : e}\n  in ${(e.stack?.match(/at \S+/g) ?? []).slice(0, 5).join(" ")} | ${where || e.stack}` })
  }
}
