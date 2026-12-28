// Starts the program in this page: its files, the renderer, then its first thread.
import { sound } from './sound.mjs'
const IMAGE = 0x20000000
/** silent(is it): the renderer has said nothing for half a minute, or speaks again; canvas; files: Map of the game's paths -> File, or nothing for the local server's own copy; addons: labels of the user's; log(text); stopped(text) */
export async function start({ canvas, files, addons, log, stopped, silent, test }) {
  if (!crossOriginIsolated) throw new Error('this page must be served with the isolation headers (web/page/server.mjs does)')
  const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: ${r.status}`); return r }
  const origin = performance.timeOrigin + performance.now(), sab = new SharedArrayBuffer(64)
  const [module, image, pack, sizes] = await Promise.all([WebAssembly.compileStreaming(get('/out/boot/boot.wasm')), get('/out/boot/image.bin').then((r) => r.arrayBuffer()), get('/out/shaders/shaders.pack').then((r) => r.arrayBuffer()), files ? null : get('/list').then((r) => r.json())])
  log(`page: everything is here after ${((performance.timeOrigin + performance.now() - origin) / 1000).toFixed(1)} s`)
  const memory = new WebAssembly.Memory({ initial: 0x6000n, maximum: 0x20000n, shared: true, address: 'i64' })
  new Uint8Array(memory.buffer).set(new Uint8Array(image), IMAGE)
  let over = false, pictures = [], pad = 0, audio = 0; const workers = new Set()
  const stop = (text) => { if (over) return; over = true; log(text); report().then(() => { for (const w of workers) w.terminate(); stopped?.(text) }) }
  const worker = (file, name, message, transfer = []) => new Promise((ready) => {
    const w = new Worker(new URL(file, import.meta.url), { type: 'module', name }); workers.add(w)
    w.onmessage = ({ data: m }) => { if (m.log) log(m.log); if (m.spawn) thread(m.spawn); if (m.pad) { pad = m.pad; audio = m.audio } if (m.ready) ready(w); if (m.picture) pictures.shift()?.(m.picture); if (m.end) { workers.delete(w); w.terminate(); ready(w) } if (m.stop) stop(m.stop) }
    w.onerror = (e) => stop(`worker ${name} failed: ${e.message}`)
    w.postMessage(message, transfer)
  })
  const thread = (t) => worker('thread.mjs', `thread ${t}`, { memory, module, thread: t, sab, origin })
  const report = () => Promise.race([thread(-1n), new Promise((r) => setTimeout(r, 3000))])
  const screen = canvas.transferControlToOffscreen()
  await worker('files.mjs', 'files', { memory, sab, sizes, files, addons })
  const gpu = await worker('screen.mjs', 'screen', { memory, module, pack, canvas: screen, test, known: await fetch('/out/shaders/pipelines.json').then((r) => (r.ok ? r.json() : [])) }, [screen])
  sound({ memory, table: audio, log, recorded: (r) => fetch('/save?name=sound.f32', { method: 'POST', body: r }) }).then(({ node }) => { if (test) setTimeout(() => node.port.postMessage(8), 17000) }).catch((e) => log(`sound: ${e}`))
  thread(0n)
  let quiet = 0; gpu.addEventListener('message', () => { if (quiet > 5) silent?.(false); quiet = 0 }) // it speaks every five seconds; ticks, not the clock, so that a sleep does not count
  const watch = setInterval(() => { if (over) clearInterval(watch); else if (!document.hidden && ++quiet === 6) silent?.(true) }, 5000)
  /** player 0 to 3 */
  const press = (player, buttons, sticks = [128, 128, 128, 128], triggers = [0, 0], there = true) => { const v = new Uint32Array(memory.buffer, pad + 16 * player, 4); v[3] = there; v[1] = sticks[0] | sticks[1] << 8 | sticks[2] << 16 | sticks[3] << 24; v[2] = triggers[0] | triggers[1] << 8; v[0] = buttons }
  return { memory, calls: sab, press, report, stop, lose: () => gpu.postMessage({ lose: true }), picture: () => new Promise((r) => { pictures.push(r); gpu.postMessage({ picture: true }) }) }
}
