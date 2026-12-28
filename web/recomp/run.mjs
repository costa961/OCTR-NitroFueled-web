// node run.mjs module.wasm image.bin records.bin out.bin          every case the CPU completed
// node run.mjs module.wasm image.bin plan.bin out.bin time        the timing plan
import { readFileSync, writeFileSync } from 'node:fs'
const [, , wasm, image, input, output, mode] = process.argv
const IMAGE = 0x20000000, RECORD = 32
const { instance } = await WebAssembly.instantiate(readFileSync(wasm), {})
const x = instance.exports
new Uint8Array(x.memory.buffer).set(readFileSync(image), IMAGE)
x.init()
const rec = Number(x.rec()), inp = readFileSync(input)
if (mode === 'time') {
  const plan = new Uint32Array(inp.buffer, inp.byteOffset, inp.length / 4), out = Buffer.alloc((plan.length / 3) * 32)
  // warm up, so that the optimizing compiler has done its work before anything is timed
  for (let i = 0; i < plan.length; i += 3) {
    x.prepare(plan[i], plan[i + 1])
    try { x.loop(plan[i], Math.min(plan[i + 2], 3000), 1) } catch { /* reported below */ }
  }
  await new Promise((r) => setTimeout(r, 1500))
  for (let i = 0; i < plan.length; i += 3) {
    const best = [Infinity, Infinity]
    let fine = 1 // 0: it trapped, as the CPU does when a repetition leaves unusable data
    for (let rep = 0; rep < 5; ++rep) for (const real of [0, 1]) {
      x.prepare(plan[i], plan[i + 1])
      const t = process.hrtime.bigint()
      try { x.loop(plan[i], plan[i + 2], real) } catch { fine = 0 }
      best[real] = Math.min(best[real], Number(process.hrtime.bigint() - t))
    }
    x.finish()
    out.writeDoubleLE((best[1] - best[0]) / plan[i + 2], (i / 3) * 32)
    out.writeDoubleLE(fine, (i / 3) * 32 + 8)
    Buffer.from(x.memory.buffer, rec + 16, 16).copy(out, (i / 3) * 32 + 16)
  }
  writeFileSync(output, out)
} else {
  // the same cases in the same order; one that traps here keeps cycles = 1 and no digest
  const out = Buffer.alloc(inp.length)
  for (let o = 0; o < inp.length; o += RECORD) {
    const fn = inp.readUInt32LE(o), n = inp.readUInt32LE(o + 4)
    out.writeUInt32LE(fn, o); out.writeUInt32LE(n, o + 4)
    try { x.one(fn, n) } catch { out.writeUInt32LE(1, o + 8); continue }
    Buffer.from(x.memory.buffer, rec + 16, 16).copy(out, o + 16)
  }
  writeFileSync(output, out)
}
