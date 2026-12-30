// Starts the program in this page: its files, the renderer, then its first thread.
import { sound } from './sound.mjs'
import { program } from './kept.mjs'
const IMAGE = 0x20000000
/** the game believes only logins signed with a key it carries: in this copy, in memory, the key of the server of one's own (web/online) */
function trust(image, key) {
  const old = [0x30, 0x82, 1, 0x0a, 2, 0x82, 1, 1, 0, 0xc0, 0xa2, 0x0b, 0x1f, 0x6c, 0xb8, 0x1b, 0x12]
  for (let k = -1; (k = image.indexOf(0xa2, k + 1)) >= 0; ) if (old.every((b, j) => image[k - 10 + j] === b)) { image.set(Uint8Array.from(key.match(/../g), (h) => parseInt(h, 16)), k - 1); return true }
  return false
}
/** silent(is it): the renderer has said nothing for half a minute, or speaks again; canvas; files: Map of the game's paths -> File, or nothing for the local server's own copy, whose sizes: path -> bytes; times: path -> when it was changed, on a server far from here: what is read is kept (kept.mjs), and came(share) tells how much of the program is here; without: paths the program is told are not there; addons: labels of the user's; ask(title, text, most, signal): the program wants a text, a promise of it or of null (the signal: it no longer does); log(text); stopped(text); settings: settings.mjs's numbers(); context: the page's AudioContext; volume; shown(n): this many pictures so far */
export async function start({ canvas, files, sizes, times, came = () => {}, addons, without = [], log, stopped, silent, ask, test, settings, shape, context, volume = 1, shown, net, online, invited }) {
  if (!crossOriginIsolated) throw new Error('this page must be served with the isolation headers (web/play.py does)')
  const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: ${r.status}`); return r }
  const origin = performance.timeOrigin + performance.now(), sab = new SharedArrayBuffer(64)
  const parts = {}, bring = (u) => (times ? program(u, (n, of) => { parts[u] = [n, of]; const all = Object.values(parts); came(all.reduce((s, p) => s + p[0], 0) / all.reduce((s, p) => s + p[1], 0)) }) : get(u))
  const [module, image, pack] = await Promise.all([WebAssembly.compileStreaming(bring('/out/boot/boot.wasm')), bring('/out/boot/image.bin').then((r) => r.arrayBuffer()), bring('/out/shaders/shaders.pack').then((r) => r.arrayBuffer())])
  log(`page: everything is here after ${((performance.timeOrigin + performance.now() - origin) / 1000).toFixed(1)} s`)
  const memory = new WebAssembly.Memory({ initial: 0x6000n, maximum: 0x20000n, shared: true, address: 'i64' })
  if (net && !trust(new Uint8Array(image), net.trusted)) { log('net: this copy of the game does not have its key where it should: offline'); net = null }
  new Uint8Array(memory.buffer).set(new Uint8Array(image), IMAGE)
  let over = false, pictures = [], pad = 0, audio = 0, ime = 0, chosen = 0, coop = 0, speakers = null, blind = false, frames = (f) => f.close(); const workers = new Set()
  const stop = (text) => { if (over) return; over = true; log(text); report().then(() => { for (const w of workers) w.terminate(); stopped?.(text) }) }
  const worker = (file, name, message, transfer = []) => new Promise((ready) => {
    const w = new Worker(new URL(file, import.meta.url), { type: 'module', name }); workers.add(w)
    w.onmessage = ({ data: m }) => { if (m.log) log(m.log); if (m.spawn) thread(m.spawn); if (m.pad) { pad = m.pad; audio = m.audio; ime = m.ime; chosen = m.settings; coop = m.coop } if (m.shown) shown?.(m.shown); if (m.online) online?.(m.online); if (m.invited) invited?.(m.invited); if (m.frame) frames(m.frame); if (m.ready) ready(w); if (m.picture) pictures.shift()?.(m.picture); if (m.end) { workers.delete(w); w.terminate(); ready(w) } if (m.stop) stop(m.stop) }
    w.onerror = (e) => stop(`worker ${name} failed: ${e.message}`)
    w.postMessage(message, transfer)
  })
  const thread = (t) => worker('thread.mjs', `thread ${t}`, { memory, module, thread: t, sab, origin })
  const report = () => Promise.race([thread(-1n), new Promise((r) => setTimeout(r, 3000))])
  if (shape) [canvas.width, canvas.height] = shape.shown ?? shape.size
  const screen = canvas.transferControlToOffscreen()
  await worker('files.mjs', 'files', { memory, sab, sizes, times, files, addons, without })
  const gpu = await worker('screen.mjs', 'screen', { memory, module, pack, canvas: screen, view: shape?.view, each: shape?.shown && { size: shape.size }, test, known: await fetch('/out/shaders/pipelines.json').then((r) => (r.ok ? r.json() : [])) }, [screen])
  if (settings) new Uint32Array(memory.buffer, chosen, 16).set(settings)
  // before the first thread: the program looks at the network as it starts
  const line = net && await worker('net.mjs', 'net', { memory, module, name: net.name, key: net.key, url: `${location.origin.replace('http', 'ws')}/online/ws` })
  const sounds = sound({ context, memory, table: audio, log, recorded: (r) => fetch('/save?name=sound.f32', { method: 'POST', body: r }) }).then((s) => { speakers = s; s.volume(volume); if (test) setTimeout(() => s.node.port.postMessage(8), 17000); return s }).catch((e) => { log(`sound: ${e}`); return null })
  thread(0n)
  let quiet = 0; gpu.addEventListener('message', () => { if (quiet > 5) silent?.(false); quiet = 0 }) // it speaks every five seconds; ticks, not the clock, so that a sleep does not count
  const watch = setInterval(() => { if (over) clearInterval(watch); else if (!document.hidden && ++quiet === 6) silent?.(true) }, 5000)
  /* a text the program asks for (boot_services.h, asked): until it has its answer, and the buttons are let go, it sees no buttons */
  let asking = null, calm = true
  const words = setInterval(async () => {
    if (over) return clearInterval(words)
    const s = new Int32Array(memory.buffer, ime, 3); if (asking) { if (Atomics.load(s, 0) !== 1) asking.abort(); return } if (Atomics.load(s, 0) !== 1) return
    const read = (at, n) => { const u = new Uint16Array(memory.buffer, at, n).slice(), e = u.indexOf(0); return String.fromCharCode(...(e < 0 ? u : u.subarray(0, e))) }
    const mine = asking = new AbortController(), text = ask ? await ask(read(ime + 12, 128), read(ime + 268, 256), s[2], mine.signal).catch(() => null) : null
    if (!mine.signal.aborted) { const u = new Uint16Array(memory.buffer, ime + 268, 256), t = (text ?? '').slice(0, s[2]); for (let k = 0; k <= t.length; ++k) u[k] = t.charCodeAt(k) || 0; s[1] = text === null ? 1 : 0; Atomics.compareExchange(s, 0, 1, 2) }
    asking = null; calm = false
  }, 50)
  /** player 0 to 3 */
  const press = (player, buttons, sticks = [128, 128, 128, 128], triggers = [0, 0], there = true) => {
    if (asking || (blind && !player)) { buttons = 0; sticks = [128, 128, 128, 128]; triggers = [0, 0] } else if (!calm && !player) { if (buttons) buttons = 0; else calm = true }
    const v = new Uint32Array(memory.buffer, pad + 16 * player, 4); v[3] = there; v[1] = sticks[0] | sticks[1] << 8 | sticks[2] << 16 | sticks[3] << 24; v[2] = triggers[0] | triggers[1] << 8; v[0] = buttons }
  /** the picture as a video track, `height` lines high, for an online session; null: where the browser cannot, the canvas itself is captured */
  const video = (height) => {
    if (!window.MediaStreamTrackGenerator) return null
    const track = new MediaStreamTrackGenerator({ kind: 'video' }), to = track.writable.getWriter(), waiting = new Int32Array(new SharedArrayBuffer(4)), stop = track.stop.bind(track)
    frames = (f) => to.write(f).catch(() => f.close()).finally(() => Atomics.sub(waiting, 0, 1)); gpu.postMessage({ far: waiting, height })
    track.stop = () => { gpu.postMessage({ far: null }); frames = (f) => f.close(); stop() }; return track
  }
  /** the adventure for two (web/recomp/coop.c): two(there) says if its races are for two from the next one on, and answers what runs: 0 not the
   *  adventure, 1 the adventure with one player, 2 with two */
  const two = (there) => { if (!coop) return 0; const c = new Uint32Array(memory.buffer, coop, 2); c[0] = +there; return c[1] }
  return { memory, two, coop: () => coop, calls: sab, video, press, report, stop, sounds, volume: (v) => { volume = v; speakers?.volume(v) },
    /** while a dialog of the page is open player 1 presses nothing, nor the one that closes it */
    join: (from) => line?.postMessage({ join: from }), blind: (is) => { blind = is; if (!is) calm = false }, lose: () => gpu.postMessage({ lose: true }), picture: () => new Promise((r) => { pictures.push(r); gpu.postMessage({ picture: true }) }) }
}
