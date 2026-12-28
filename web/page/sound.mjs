// What the program plays -> the speakers. The runtime (boot_services.h) leaves each port's sound, folded to stereo, in a ring
// in shared memory; this reads them on the browser's sound thread and tells back how far it got, which keeps the pace.
// Table: 25 ports of 24 bytes: used, written, read (frames), playing; then the ring's address
const PORTS = 25, FRAMES = 16384, WAIT = 2400 // frames kept ready: 50 ms
if (typeof AudioWorkletProcessor !== 'undefined') registerProcessor('program', class extends AudioWorkletProcessor {
  constructor({ processorOptions: { buffer, table } }) {
    super()
    this.u32 = new Uint32Array(buffer); this.f32 = new Float32Array(buffer); this.table = table / 4
    this.port.onmessage = ({ data }) => { this.take = new Float32Array(data * 96000); this.taken = 0 } // seconds to record
    this.on = new Uint8Array(PORTS); this.empty = 0; this.peak = 0; this.power = 0; this.blocks = 0
  }
  process(_, [out]) {
    const [l, r] = out, n = l.length, { u32, f32 } = this
    for (let p = 0; p < PORTS; ++p) {
      const t = this.table + 6 * p, ring = u32[t + 4] / 4
      if (!ring) continue
      const written = Atomics.load(u32, t + 1); let read = Atomics.load(u32, t + 2), ready = written - read >>> 0
      if (!this.on[p] || ready > FRAMES / 2) { // starts, or comes back after a stop, a little behind the program
        if (!Atomics.load(u32, t) || (!this.on[p] && ready < WAIT)) continue
        read = written - WAIT >>> 0; ready = WAIT; this.on[p] = 1
      }
      if (ready < n) { this.on[p] = 0; if (Atomics.load(u32, t)) ++this.empty; Atomics.store(u32, t + 3, 0); continue }
      for (let i = 0; i < n; ++i) { const at = ring + ((read + i) % FRAMES) * 2; l[i] += f32[at]; r[i] += f32[at + 1] }
      Atomics.store(u32, t + 2, read + n >>> 0); Atomics.store(u32, t + 3, 1)
    }
    for (const c of [l, r]) for (let i = 0; i < n; ++i) { const a = Math.abs(c[i]); if (a > 0.9) c[i] = Math.sign(c[i]) * (0.9 + 0.1 * Math.tanh((a - 0.9) * 10)); if (a > this.peak) this.peak = a; this.power += c[i] * c[i] }
    if (this.take) { for (let i = 0; i < n; ++i) { this.take[this.taken++] = l[i]; this.take[this.taken++] = r[i] } if (this.taken >= this.take.length) { this.port.postMessage({ record: this.take }); this.take = null } }
    if (++this.blocks === 1875) { this.port.postMessage({ peak: this.peak, level: Math.sqrt(this.power / (this.blocks * n * 2)), empty: this.empty }); this.blocks = this.peak = this.power = this.empty = 0 } // every 5 s
    return true
  }
})
/** context: the page's, made while it was being clicked. volume(0 to 1) is this computer's own; stream() is the sound for the friends */
export async function sound({ context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }), memory, table, log, recorded }) {
  await context.audioWorklet.addModule(new URL('sound.mjs', import.meta.url))
  const node = new AudioWorkletNode(context, 'program', { numberOfInputs: 0, outputChannelCount: [2], processorOptions: { buffer: memory.buffer, table } })
  node.port.onmessage = ({ data: d }) => d.record ? recorded(d.record) : log(`sound: level ${d.level.toFixed(4)}, peak ${d.peak.toFixed(2)}, ran dry ${d.empty} times`)
  const level = context.createGain(); node.connect(level).connect(context.destination)
  // a browser plays nothing before the person touches the page
  const wake = () => { if (context.state !== 'running') context.resume() }
  for (const e of ['pointerdown', 'keydown']) addEventListener(e, wake)
  let far = null
  wake(); return { context, node, volume: (v) => { level.gain.value = v }, stream: () => { if (!far) node.connect(far = context.createMediaStreamDestination()); return far.stream } }
}
