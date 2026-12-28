// The game from a server of yours far from here (web/deploy): what was read once stays on this computer, in the browser's
// private storage, so that a track comes over the network only the first time.
//   game/<file>        the pieces that came, in the order they came: at their own places, one near the end of a file would
//                      take the disk of all those before it
//   game/<file>.have   what it is a copy of, then for each piece where it is, counted from 1; 0: it is not here
// As a worker named "download" it brings in everything.
const BLOCK = 1 << 20, RUN = 8, AT_ONCE = 4, MARK = 64, FOLDER = 'game', PROGRAM = 'ctr-program'
const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create: true })
const mark = (size, time) => `${size} ${time}`.padEnd(MARK)
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

/** bytes from..to of a file of the server's; a network that fails for a moment is asked again */
export async function part(name, from, to) {
  for (let k = 0; ; ++k) {
    try {
      const r = await fetch('/game/' + name.split('/').map(encodeURIComponent).join('/'), { headers: { Range: `bytes=${from}-${to - 1}` } }), d = r.status === 206 ? new Uint8Array(await r.arrayBuffer()) : null
      if (d?.length === to - from) return d
      throw new Error(`${name}: the server answered ${r.status}`)
    } catch (e) { if (k === 4) throw e; await pause(500 * 2 ** k) }
  }
}

/** times: the server's files -> when each was changed; -> { bytes({ name, size }, from, to), fill(files, told), close() } */
export async function keeper(times, say = () => {}) {
  const dir = await folder(), all = new Map(); let room = true
  async function open(f) { // null: this one cannot be kept (another tab has it)
    let data, notes
    try {
      const name = encodeURIComponent(f.name), of = new TextEncoder().encode(mark(f.size, times[f.name])), old = new Uint8Array(MARK)
      data = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle(); notes = await (await dir.getFileHandle(`${name}.have`, { create: true })).createSyncAccessHandle()
      const have = new Uint32Array(Math.ceil(f.size / BLOCK)); notes.read(old, { at: 0 })
      if (old.every((b, k) => b === of[k])) notes.read(have, { at: MARK }); else { notes.truncate(0); data.truncate(0); notes.write(of, { at: 0 }) }
      return { data, notes, have, next: have.reduce((a, b) => Math.max(a, b), 0), changed: false }
    } catch (e) { data?.close(); notes?.close(); say(`files: ${f.name} is not kept on this computer: ${e.message}`); return null }
  }
  const entry = (f) => { let e = all.get(f.name); if (!e) all.set(f.name, e = open(f).then((x) => { all.set(f.name, x ?? false); return x })); return e }
  const tidy = () => { for (const e of all.values()) if (e?.changed) { e.changed = false; e.data.flush(); e.notes.write(e.have, { at: MARK }); e.notes.flush() } } // the pieces first, then that they are there
  const often = setInterval(tidy, 3000)
  /** pieces a..b, that are not here */
  async function bring(f, e, a, b) {
    const d = await part(f.name, a * BLOCK, Math.min(f.size, (b + 1) * BLOCK))
    for (let k = a; k <= b; ++k) if (!e.have[k]) { const one = d.subarray((k - a) * BLOCK, (k - a + 1) * BLOCK); if (e.data.write(one, { at: e.next * BLOCK }) !== one.length) throw new Error('the disk is full'); e.have[k] = ++e.next; e.changed = true }
    return d.length
  }
  function* lacking(e, first, last) { for (let a = first; a <= last; ++a) if (!e.have[a]) { let b = a; while (b < last && b - a < RUN - 1 && !e.have[b + 1]) ++b; yield [a, b]; a = b } }
  const full = (e) => { if (room) { room = false; say(`files: no more of the game is kept on this computer: ${e.message}`) } }
  return {
    async bytes(f, from, to) {
      let e = all.get(f.name); if (e === undefined || e instanceof Promise) e = await entry(f)
      if (!e) return part(f.name, from, to)
      const runs = [...lacking(e, Math.floor(from / BLOCK), Math.floor((to - 1) / BLOCK))]
      if (runs.length) { if (!room) return part(f.name, from, to); try { await Promise.all(runs.map(([a, b]) => bring(f, e, a, b))) } catch (x) { if (/server answered|fetch/i.test(x.message)) throw x; full(x); return part(f.name, from, to) } }
      const d = new Uint8Array(to - from)
      for (let at = from; at < to; ) { // pieces that lie one after the other are read together
        const k = Math.floor(at / BLOCK); let b = k; while ((b + 1) * BLOCK < to && e.have[b + 1] === e.have[b] + 1) ++b
        const end = Math.min(to, (b + 1) * BLOCK); e.data.read(d.subarray(at - from, end - from), { at: (e.have[k] - 1) * BLOCK + at % BLOCK }); at = end
      }
      return d
    },
    /** everything that lacks; told(bytes that came) */
    async fill(files, told, stopped) {
      const work = (async function* () { for (const f of files) { if (!f.size) continue; const e = await entry(f); if (!e) throw new Error('the game is open in another tab'); for (const r of lacking(e, 0, e.have.length - 1)) yield [f, e, ...r] } })()
      let failed = null
      await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (;;) { if (failed || stopped()) return; const n = await work.next().catch((x) => { failed ??= x; return { done: true } }); if (n.done) return; try { told(await bring(...n.value)) } catch (x) { failed ??= x } } }))
      if (failed) throw failed
    },
    close() { clearInterval(often); tidy(); for (const e of all.values()) if (e?.data) { e.data.close(); e.notes.close() } all.clear() },
  }
}

/** how many bytes of the game are here already */
export async function here(sizes, times) {
  const dir = await folder(), text = new TextDecoder(); let sum = 0
  const one = async ([name, size]) => {
    const d = await dir.getFileHandle(`${encodeURIComponent(name)}.have`).then((h) => h.getFile()).then((f) => f.arrayBuffer()).catch(() => null)
    if (!d || text.decode(d.slice(0, MARK)) !== mark(size, times[name])) return
    new Uint32Array(d, MARK, (d.byteLength - MARK) >> 2).forEach((is, k) => { if (is) sum += Math.min(BLOCK, size - k * BLOCK) })
  }
  await Promise.all(Object.entries(sizes).map(one)); return sum
}
export async function forget() { await (await navigator.storage.getDirectory()).removeEntry(FOLDER, { recursive: true }).catch((e) => { if (e.name !== 'NotFoundError') throw e }); await caches.delete(PROGRAM) }

/** download(sizes, times, told(bytes)) -> { done: a promise, stop(): a promise; what came stays } */
export function download(sizes, times, told) {
  const w = new Worker(new URL('kept.mjs', import.meta.url), { type: 'module', name: 'download' }); let end, fail
  const done = new Promise((y, n) => { end = y; fail = n }); w.onerror = (e) => fail(new Error(e.message))
  w.onmessage = ({ data: m }) => { if (m.came) told(m.came); if (m.over) { w.terminate(); m.failed ? fail(new Error(m.failed)) : end() } }
  w.postMessage({ sizes, times }); return { done, stop: () => { w.postMessage('stop'); return done.catch(() => {}) } }
}
if (typeof WorkerGlobalScope !== 'undefined' && self.name === 'download') {
  let stop = false
  self.onmessage = async ({ data }) => {
    if (data === 'stop') { stop = true; return }
    let k = null, failed = '', came = 0; const tell = setInterval(() => { if (came) postMessage({ came }); came = 0 }, 500)
    try { k = await keeper(data.times); await k.fill(Object.entries(data.sizes).map(([name, size]) => ({ name, size })), (n) => { came += n }, () => stop) } catch (e) { failed = e.message }
    try { k?.close() } catch (e) { failed ||= e.message }
    clearInterval(tell); postMessage({ came, over: true, failed })
  }
}

/** a file made from the game (the program, the shaders), kept until the server has another; told(bytes that came, of how many) */
export async function program(url, told) {
  const head = await fetch(url, { method: 'HEAD' }); if (!head.ok) throw new Error(`${url}: ${head.status}`)
  const size = +head.headers.get('X-Size'), key = `${url}?${encodeURIComponent(head.headers.get('X-Version'))}`, box = await caches.open(PROGRAM).catch(() => null), old = await box?.match(key)
  if (old) { told(size, size); return old }
  const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`)
  let n = 0; const fresh = new Response(r.body.pipeThrough(new TransformStream({ transform(d, to) { told(n += d.length, size); to.enqueue(d) } })), { headers: { 'Content-Type': r.headers.get('Content-Type') } })
  if (!box) return fresh
  for (const k of await box.keys()) if (new URL(k.url).pathname === url) await box.delete(k)
  try { await box.put(key, fresh); return await box.match(key) } catch { return fetch(url) } // no room for it
}
