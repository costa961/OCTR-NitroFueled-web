// The renderer's worker: the canvas, the queue, and the module's own functions for reading the console's textures.
import { renderer } from './gpu.mjs'
let r
const LOST = 'The graphics card was taken away from the game (this can happen when the computer sleeps). Reload the page to play again: what the game had saved is kept.'
self.onmessage = async ({ data }) => {
  if (data.picture) { const [w, h, row, bytes] = await r.picture(); postMessage({ picture: { w, h, row, bytes } }, [bytes.buffer]); return }
  if (data.far !== undefined) { r.send(data.far && ((frame) => postMessage({ frame }, [frame])), data.height, data.far); return }
  if (data.lose) { r.device.destroy(); return } // for a test
  try {
    const { memory, module, pack, canvas, view, each } = data
    const none = () => { throw new Error('the renderer does not call this') }
    const env = Object.fromEntries(WebAssembly.Module.imports(module).filter((i) => i.kind === 'function').map((i) => [i.name, none]))
    const text = (p) => { const b = new Uint8Array(memory.buffer); let e = Number(p); while (b[e]) ++e; return new TextDecoder().decode(b.slice(Number(p), e)) }
    Object.assign(env, { memory, sin: Math.sin, cos: Math.cos, pow: Math.pow, log2: Math.log2, stop: (f) => { throw new Error(text(f)) } })
    const { exports: x } = await WebAssembly.instantiate(module, { env }) // on the module's own stack, which no thread uses
    r = await renderer({ memory, at: Number(x.gfx_state()), pack, canvas, view, each, coop: Number(x.coop_at?.() ?? 0), log: (log) => postMessage({ log }), lost: () => postMessage({ stop: LOST }), tools: { ...x, scratch: (n) => Number(x.gfx_scratch(BigInt(n))) } })
    postMessage({ ready: true, pad: Number(x.pad()), settings: Number(x.settings_at()), ime: Number(x.ime()), audio: Number(x.audio()), coop: Number(x.coop_at?.() ?? 0) })
    // the pipelines earlier runs needed: this browser's own list, or the one beside the shaders
    let store = null, known = data.known ?? []
    try { store = await (await navigator.storage.getDirectory()).getFileHandle('pipelines.json', { create: true }); const own = await (await store.getFile()).text(); if (own) known = [...known, ...JSON.parse(own)] } catch { /* not kept */ }
    const all = new Map(known.map((d) => [JSON.stringify(d), d])); r.prepare(all.values())
    let saved = 0
    setInterval(async () => { // whatever this run added
      if (r.fresh.length === saved) return; saved = r.fresh.length
      for (const d of r.fresh) all.set(JSON.stringify(d), d)
      const text = JSON.stringify([...all.values()]); if (data.test) fetch('/save?name=pipelines.json', { method: 'POST', body: text })
      if (store) try { const w = await store.createWritable(); await w.write(text); await w.close() } catch { /* not kept */ }
    }, 5000)
    let told = 0; setInterval(() => { const n = r.frames(); if (n !== told) postMessage({ shown: told = n }) }, 500)
    await r.run()
  } catch (e) { postMessage({ stop: `the renderer stopped: ${e.stack ?? e}` }) }
}
