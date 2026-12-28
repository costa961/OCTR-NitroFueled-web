// The saves (files.mjs keeps them in this browser's storage, "user/", under their whole path) to a .zip file and back, while the game does not run.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; ++k) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n >>> 0 })
const crc = (b) => { let c = ~0; for (const x of b) c = TABLE[(c ^ x) & 255] ^ c >>> 8; return ~c >>> 0 }
const root = async (create) => (await navigator.storage.getDirectory()).getDirectoryHandle('user', { create })
const SAVE = /^(savedata\/|trophies\.bin$)/

/** files: [path, bytes]... -> Blob */
export function zip(files) {
  const parts = [], list = [], d = new Date(), time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, date = d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate(); let at = 0
  const head = (bytes, fields) => { const v = new DataView(new ArrayBuffer(bytes)); for (const [o, size, x] of fields) v[size === 4 ? 'setUint32' : 'setUint16'](o, x, true); return new Uint8Array(v.buffer) }
  for (const [path, data] of files) {
    const name = new TextEncoder().encode(path), common = (o) => [[o, 2, 20], [o + 2, 2, 0x800], [o + 6, 2, time], [o + 8, 2, date], [o + 10, 4, crc(data)], [o + 14, 4, data.length], [o + 18, 4, data.length], [o + 22, 2, name.length]]
    parts.push(head(30, [[0, 4, 0x04034b50], ...common(4)]), name, data); list.push(head(46, [[0, 4, 0x02014b50], [4, 2, 20], ...common(6), [42, 4, at]]), name); at += 30 + name.length + data.length
  }
  const size = list.reduce((n, p) => n + p.length, 0)
  return new Blob([...parts, ...list, head(22, [[0, 4, 0x06054b50], [8, 2, files.length], [10, 2, files.length], [12, 4, size], [16, 4, at]])], { type: 'application/zip' })
}
/** Blob -> [path, bytes]... */
export async function unzip(blob) {
  const b = await blob.arrayBuffer(), v = new DataView(b), out = []; let e = b.byteLength - 22
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) --e; if (e < 0) throw new Error('this is not a .zip file')
  for (let n = v.getUint16(e + 10, true), at = v.getUint32(e + 16, true); n--;) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error('this .zip file is damaged')
    const method = v.getUint16(at + 10, true), sum = v.getUint32(at + 16, true), size = v.getUint32(at + 20, true), name = v.getUint16(at + 28, true), local = v.getUint32(at + 42, true), path = new TextDecoder().decode(new Uint8Array(b, at + 46, name))
    at += 46 + name + v.getUint16(at + 30, true) + v.getUint16(at + 32, true); if (path.endsWith('/')) continue
    let data = new Uint8Array(b, local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true), size)
    if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); else if (method) throw new Error('this .zip file is packed in a way the browser does not know')
    if (crc(data) !== sum) throw new Error(`${path} is damaged`); out.push([path, data])
  }
  return out
}
/** -> a Blob, or null when there is nothing */
export async function take() { const files = []; try { for await (const [name, h] of (await root(false)).entries()) { const path = decodeURIComponent(name).slice(1); if (SAVE.test(path)) files.push([path, new Uint8Array(await (await h.getFile()).arrayBuffer())]) } } catch { /* none yet */ } return files.length ? zip(files) : null }
/** -> how many files came back; the ones of the same name are replaced */
export async function bring(blob) {
  const files = (await unzip(blob)).filter(([p]) => SAVE.test(p) && !p.split('/').some((x) => !x || x === '.' || x === '..' || x.includes('\\'))); if (!files.length) throw new Error('there are no saves of this game in it')
  const top = await root(true)
  for (const [path, data] of files) { const w = await (await top.getFileHandle(encodeURIComponent('/' + path), { create: true })).createWritable(); await w.write(data); await w.close() }
  return files.length
}
