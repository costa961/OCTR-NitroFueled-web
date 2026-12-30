// The program's files, for all its threads: one worker does what they ask, one request at a time, while they wait.
//   /app0      the user's own game: File objects from a folder they chose, or the local server's /game/; never written
//   the rest   saves and temporary files: in memory, and kept in the browser's private storage (OPFS, "user/")
// Request (calls.sab): Int32 [0] lock, [1] state (1 asked, 2 answered), [2] operation; BigInt64 [2..6] arguments, [7] the result
import { keeper, part } from './kept.mjs'
export const OPERATIONS = ['open', 'close', 'read', 'write', 'path', 'list', 'stat']
export function caller(sab) {
  const s = new Int32Array(sab), a = new BigInt64Array(sab)
  return (name, ...args) => {
    // whoever has slept takes it as 2, "others may wait": taken as 1, the next one would never be woken
    if (Atomics.compareExchange(s, 0, 0, 1) !== 0) while (Atomics.exchange(s, 0, 2) !== 0) Atomics.wait(s, 0, 2)
    args.forEach((v, k) => { a[2 + k] = BigInt(v) }); s[2] = OPERATIONS.indexOf(name)
    Atomics.store(s, 1, 1); Atomics.notify(s, 1)
    while (Atomics.load(s, 1) !== 2) Atomics.wait(s, 1, 1)
    const r = a[7]; Atomics.store(s, 1, 0)
    if (Atomics.exchange(s, 0, 0) === 2) Atomics.notify(s, 0, 1)
    return r
  }
}
/** the worker's side of caller(): does(name, arguments) for each request, one after the other, for ever; it may answer with a promise */
export async function answer(sab, does) {
  const s = new Int32Array(sab), a = new BigInt64Array(sab)
  for (;;) {
    const state = Atomics.load(s, 1) // read once: a request that comes between two readings would be slept over
    if (state !== 1) { const w = Atomics.waitAsync(s, 1, state); if (w.async) await w.value; continue }
    let r = does(OPERATIONS[s[2]], [a[2], a[3], a[4], a[5]]); if (r instanceof Promise) r = await r
    a[7] = BigInt(r); Atomics.store(s, 1, 2); Atomics.notify(s, 1)
  }
}
const normal = (p) => { const out = []; for (const x of p.split('/')) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x) } return '/' + out.join('/') }

if (typeof WorkerGlobalScope !== 'undefined' && self.name === 'files') self.onmessage = async ({ data: { memory, sab, sizes, times, files, addons = [], without = [] } }) => {
  const say = (log) => postMessage({ log }), NOW = () => Date.now() / 1000
  /* the game: names as the program spells them, found without regard to case */
  const game = new Map(), folders = new Map([['', new Map()]])
  const add = (name, size, file) => {
    game.set(name.toLowerCase(), { name, size, file })
    const parts = name.split('/'); for (let k = parts.length; k > 0; --k) { const dir = parts.slice(0, k - 1).join('/').toLowerCase(); if (!folders.has(dir)) folders.set(dir, new Map()); folders.get(dir).set(parts[k - 1], k < parts.length) }
  }
  const wanted = ([name]) => !without.includes(name.toLowerCase()) // the program does without a video that is not there
  if (files) for (const [name, file] of [...files].filter(wanted)) add(name, file.size, file); else for (const [name, size] of Object.entries(sizes).filter(wanted)) add(name, size)
  const kept = times && !files ? await keeper(times, say).catch((e) => { say(`files: the game is not kept on this computer: ${e.message}`); return null }) : null
  /* the user's */
  const mine = new Map(), dirs = new Set(['/']); let store = null
  const grow = (f, n) => { if (f.data.length < n) { const d = new Uint8Array(Math.max(n, f.data.length * 2, 4096)); d.set(f.data.subarray(0, f.size)); f.data = d } }
  try {
    store = await (await navigator.storage.getDirectory()).getDirectoryHandle('user', { create: true })
    for await (const [name, handle] of store.entries()) { const file = await handle.getFile(), p = decodeURIComponent(name); mine.set(p, { data: new Uint8Array(await file.arrayBuffer()), size: file.size, time: file.lastModified / 1000 }); for (let d = p; (d = d.slice(0, d.lastIndexOf('/'))); ) dirs.add(d) }
  } catch (e) { say(`files: saves will not be kept: ${e.message}`) }
  { const data = new TextEncoder().encode(addons.join('')); mine.set('/addons.bin', { data, size: data.length, time: NOW() }) } // asked anew every time, never kept
  let writing = Promise.resolve()
  const keep = (p) => { if (!store || p.startsWith('/temp') || p.startsWith('/dev')) return; writing = writing.then(async () => {
    const f = mine.get(p), name = encodeURIComponent(p)
    if (!f) return store.removeEntry(name).catch(() => {})
    const w = await (await store.getFileHandle(name, { create: true })).createWritable(); await w.write(f.data.slice(0, f.size)); await w.close()
  }).catch((e) => say(`files: ${p} was not kept: ${e.message}`)) }
  const E = { ENOENT: 2, EIO: 5, EBADF: 9, EEXIST: 17, ENOTDIR: 20, EISDIR: 21, EINVAL: 22, EROFS: 30, ENOTEMPTY: 66 }, fail = (e) => { throw { errno: E[e] } }
  const bytes = (p, n) => new Uint8Array(memory.buffer, Number(p), Number(n))
  const text = (p) => { const b = new Uint8Array(memory.buffer); let e = Number(p); const s = e; while (b[e]) ++e; return new TextDecoder().decode(b.slice(s, e)) }
  const open = new Map(); let next = 3
  const inGame = (g) => (g === '/app0' ? '' : g.startsWith('/app0/') ? g.slice(6).toLowerCase() : null)
  const blocks = new Map(), BLOCK = 1 << 20, KEPT = 64, AHEAD = 4 // the last pieces read, and those on their way
  async function fetchBytes(f, from, to) {
    if (f.file) return new Uint8Array(await f.file.slice(from, to).arrayBuffer())
    return kept ? kept.bytes(f, from, to) : part(f.name, from, to)
  }
  /** piece b of a file: its bytes, or a promise of them */
  function block(f, b) {
    const key = `${b} ${f.name}`; let d = blocks.get(key)
    if (d) { blocks.delete(key); blocks.set(key, d); return d }
    d = fetchBytes(f, b * BLOCK, Math.min(f.size, (b + 1) * BLOCK)).then((x) => { if (blocks.get(key) === d) blocks.set(key, x); return x })
    d.catch(() => { if (blocks.get(key) === d) blocks.delete(key) }) // whoever waits for it is told, and the next one tries again
    blocks.set(key, d); if (blocks.size > KEPT) blocks.delete(blocks.keys().next().value)
    return d
  }
  function readGame(f, at, n, to) { // small reads through the pieces kept in memory; a file read in order is read ahead
    n = Math.max(0, Math.min(n, f.size - at)); if (!n) return 0
    if (n >= BLOCK / 2) return (async () => { for (let k = 0; k < n; k += 16 << 20) { const d = await fetchBytes(f, at + k, Math.min(at + n, at + k + (16 << 20))); new Uint8Array(memory.buffer).set(d, to + k) } return n })()
    const first = Math.floor(at / BLOCK), last = Math.floor((at + n - 1) / BLOCK), parts = [] // of so few bytes: one piece or two
    for (let b = first; b <= last; ++b) parts.push(block(f, b))
    if (first === f.last || first === f.last + 1) for (let b = last + 1; b <= last + AHEAD && b * BLOCK < f.size; ++b) if (!blocks.has(`${b} ${f.name}`)) block(f, b)
    f.last = last
    const put = (all) => { let done = 0; all.forEach((d, k) => { const o = at + done - (first + k) * BLOCK, part = d.subarray(o, o + n - done); new Uint8Array(memory.buffer).set(part, to + done); done += part.length }); return n }
    return parts.some((d) => d instanceof Promise) ? Promise.all(parts).then(put) : put(parts)
  }
  const DO = {
    open(p, flags) {
      const g = normal(text(p)), inside = inGame(g), w = flags & 3n
      if (inside !== null) {
        if (w) fail('EROFS')
        const f = game.get(inside), dir = folders.has(inside)
        if (!f && !dir) { say(`open ${g}: not found`); fail('ENOENT') }
        open.set(next, { game: f, dir, at: 0 }); say(`open ${g} -> ${next}`); return next++
      }
      let f = mine.get(g)
      if (!f && dirs.has(g)) { if (w) fail('EISDIR'); open.set(next, { dir: true, at: 0 }); return next++ }
      if (!f && !(flags & 0x200n)) { say(`open ${g}: not found`); fail('ENOENT') }
      if (f && flags & 0x800n) fail('EEXIST')
      if (!f) { f = { data: new Uint8Array(0), size: 0, time: NOW() }; mine.set(g, f); for (let d = g; (d = d.slice(0, d.lastIndexOf('/'))); ) dirs.add(d); if (w) f.dirty = true }
      if (w && flags & 0x400n) { f.size = 0; f.dirty = true }
      open.set(next, { file: f, path: g, at: 0, append: !!(flags & 8n) }); say(`open ${g} -> ${next}`); return next++
    },
    close(fd) { const h = open.get(Number(fd)); if (!h) fail('EBADF'); open.delete(Number(fd)); if (h.file?.dirty) { h.file.dirty = false; keep(h.path) } return 0 },
    read(fd, p, n, o) {
      const h = open.get(Number(fd)); if (!h) fail('EBADF'); if (h.dir) fail('EISDIR')
      const at = o < 0n ? h.at : Number(o), moved = (r) => { if (o < 0n) h.at += r; return r }; let r
      if (h.game) r = readGame(h.game, at, Number(n), Number(p)); else { r = Math.max(0, Math.min(Number(n), h.file.size - at)); bytes(p, r).set(h.file.data.subarray(at, at + r)) }
      return r instanceof Promise ? r.then(moved) : moved(r)
    },
    write(fd, p, n, o) {
      if (fd === 1n || fd === 2n) { say('program: ' + new TextDecoder().decode(bytes(p, n).slice()).trimEnd()); return n }
      const h = open.get(Number(fd)); if (!h?.file) fail('EBADF')
      const f = h.file, at = o < 0n ? (h.append ? f.size : h.at) : Number(o), end = at + Number(n)
      grow(f, end); if (at > f.size) f.data.fill(0, f.size, at); f.data.set(bytes(p, n), at); f.size = Math.max(f.size, end); f.time = NOW(); f.dirty = true
      if (o < 0n) h.at = end; return n
    },
    path(what, p, q, n) {
      const cut = (f, name) => { const z = Number(n); grow(f, z); if (z > f.size) f.data.fill(0, f.size, z); f.size = z; f.time = NOW(); f.dirty = false; keep(name) }
      if (what === 5n) { const h = open.get(Number(q)); if (!h?.file) fail('EBADF'); cut(h.file, h.path); return 0 }
      const g = normal(text(p)); if (inGame(g) !== null) fail('EROFS')
      const f = mine.get(g), used = () => [...mine.keys(), ...dirs].some((x) => x.startsWith(g + '/'))
      if (what === 0n) { if (f || dirs.has(g)) fail('EEXIST'); dirs.add(g) }
      else if (what === 1n) { if (!dirs.has(g)) fail('ENOENT'); if (used()) fail('ENOTEMPTY'); dirs.delete(g) }
      else if (what === 2n) { if (!f) fail('ENOENT'); mine.delete(g); keep(g) }
      else if (what === 3n) {
        const to = normal(text(q)); if (inGame(to) !== null) fail('EROFS'); if (!f && !dirs.has(g)) fail('ENOENT')
        for (const [k, v] of [...mine]) if (k === g || k.startsWith(g + '/')) { mine.delete(k); keep(k); mine.set(to + k.slice(g.length), v); keep(to + k.slice(g.length)) }
        for (const d of [...dirs]) if (d === g || d.startsWith(g + '/')) { dirs.delete(d); dirs.add(to + d.slice(g.length)) }
        for (let d = to; (d = d.slice(0, d.lastIndexOf('/'))); ) dirs.add(d)
      } else if (what === 4n) { if (!f) fail('ENOENT'); cut(f, g) }
      else for (let d = g; d; d = d.slice(0, d.lastIndexOf('/'))) dirs.add(d)
      return 0
    },
    list(p, o, n) {
      const g = normal(text(p)), inside = inGame(g), all = new Map()
      if (inside !== null) { if (!folders.has(inside)) fail('ENOENT'); for (const [k, d] of folders.get(inside)) all.set(k, d) }
      else { if (!dirs.has(g)) fail('ENOENT'); const at = g === '/' ? '/' : g + '/'; for (const [k, d] of [...[...dirs].map((x) => [x, true]), ...[...mine.keys()].map((x) => [x, false])]) if (k.startsWith(at) && k !== at && !k.slice(at.length).includes('/')) all.set(k.slice(at.length), d) }
      const b = new TextEncoder().encode([...all].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, d]) => (d ? 'd' : 'f') + k + '\0').join(''))
      if (b.length > Number(n)) fail('EINVAL'); bytes(o, b.length).set(b); return b.length
    },
    stat(p, fd, o) {
      let dir, size = 0, time = 1.6e9
      if (fd >= 0n) { const h = open.get(Number(fd)); if (!h) fail('EBADF'); dir = h.dir && !h.game; size = h.game?.size ?? h.file?.size ?? 0; time = h.file?.time ?? time } else {
        const g = normal(text(p)), inside = inGame(g)
        const f = inside !== null ? game.get(inside) : mine.get(g); dir = inside !== null ? !f && folders.has(inside) : !f && dirs.has(g)
        if (!f && !dir) fail('ENOENT'); size = f?.size ?? 0; time = f?.time ?? time
      }
      new Float64Array(memory.buffer, Number(o), 3).set([dir ? 1 : 0, size, time]); return 0
    },
  }
  say(`files: ${game.size} of the game, ${mine.size} of the user`); postMessage({ ready: true })
  let slow = 0; const late = (name, args, start) => (r) => { const t = performance.now() - start; if (t > 25 && ++slow <= 300) say(`files: ${name} ${open.get(Number(args[0]))?.game?.name ?? ''} took ${t.toFixed(0)} ms`); return r }
  await answer(sab, (name, args) => {
    const start = performance.now(), failed = (e) => { if (!e.errno) say(`files: ${name}: ${e.stack ?? e}`); return -(e.errno ?? 5) }
    try { const r = DO[name](...args); return r instanceof Promise ? r.catch(failed).then(late(name, args, start)) : r } catch (e) { return failed(e) }
  })
}
