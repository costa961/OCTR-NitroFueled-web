// Finds the user's own game in a folder they chose: the base game, its update and their add-ons (DLC), wherever they
// are inside; as web/tools/find_game.py does. Nothing leaves the browser.
/** param.sfo -> its values */
export function sfo(buffer) {
  const v = new DataView(buffer), u8 = new Uint8Array(buffer), out = {}, text = new TextDecoder()
  if (v.getUint32(0, true) !== 0x46535000) throw new Error('not a param.sfo')
  const keys = v.getUint32(8, true), values = v.getUint32(12, true), n = v.getUint32(16, true)
  for (let i = 0; i < n; ++i) {
    const e = 20 + 16 * i, key = keys + v.getUint16(e, true), size = v.getUint32(e + 4, true), at = values + v.getUint32(e + 12, true)
    out[text.decode(u8.subarray(key, u8.indexOf(0, key)))] = v.getUint16(e + 2, true) === 0x404 ? v.getUint32(at, true) : text.decode(u8.subarray(at, at + size)).replace(/\0+$/, '')
  }
  return out
}
/** the param.sfo of a package, which add-ons keep open */
async function packageInfo(file) {
  const head = new DataView(await file.slice(0, 0x1000).arrayBuffer())
  if (head.byteLength < 0x1000 || head.getUint32(0) !== 0x7f434e54) return null
  const n = head.getUint32(0x10), at = head.getUint32(0x18), t = new DataView(await file.slice(at, at + 32 * n).arrayBuffer())
  for (let e = 0; e + 32 <= t.byteLength; e += 32) if (t.getUint32(e) === 0x1000 && !(t.getUint32(e + 8) >>> 31)) return sfo(await file.slice(t.getUint32(e + 16), t.getUint32(e + 16) + t.getUint32(e + 20)).arrayBuffer())
  return null
}
/** everything in a FileSystemDirectoryHandle: [path, File] */
export async function* walk(folder, at = '') {
  for await (const [name, h] of folder.entries()) if (h.kind === 'directory') yield* walk(h, `${at}${name}/`); else yield [at + name, await h.getFile()]
}
/** entries: [path, File]; made: what the translated program was made from. -> { name, version, files: Map, addons: [{ label, name }] } */
export async function find(entries, made) {
  const all = new Map(); for await (const [path, file] of entries) all.set(path, file)
  const games = [], others = []
  for (const [path, file] of all) {
    if (/(^|\/)sce_sys\/param\.sfo$/i.test(path)) {
      let info; try { info = sfo(await file.arrayBuffer()) } catch { continue }
      const at = path.slice(0, -'sce_sys/param.sfo'.length); if (all.has(at + 'eboot.bin')) games.push({ at, info }); else others.push(info)
    } else if (/\.pkg$/i.test(path)) { const info = await packageInfo(file).catch(() => null); if (info) others.push(info) }
  }
  const base = games.find((g) => g.info.CATEGORY === 'gd' && g.info.TITLE_ID === made.title) ?? games.find((g) => g.info.CATEGORY === 'gd')
  if (!base) throw new Error('No base game in this folder. Choose the folder that holds your decrypted dump: somewhere inside it there must be eboot.bin with sce_sys/param.sfo beside it.')
  const title = base.info.TITLE_ID, update = games.filter((g) => g.info.CATEGORY === 'gp' && g.info.TITLE_ID === title).sort((a, b) => (a.info.APP_VER < b.info.APP_VER ? 1 : -1))[0]
  const files = new Map(), taken = new Set()
  for (const g of [update, base]) if (g) for (const [path, file] of all) if (path.startsWith(g.at)) { const name = path.slice(g.at.length), key = name.toLowerCase(); if (!taken.has(key)) { taken.add(key); files.set(name, file) } }
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await files.get('eboot.bin').arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('')
  const version = (update ?? base).info.APP_VER
  if (hash !== made.eboot) throw new Error(update ? `This is ${title}, version ${version}, but the program here was made from another copy of the game (${made.title}). Run web/build.py with this folder.`
    : `Found ${title} version ${version}, without its update: choose a folder that holds the update 1.21 too.`)
  const addons = new Map()
  for (const i of others) { const label = i.CONTENT_ID?.split('-').pop() ?? ''; if (i.TITLE_ID === title && i.CATEGORY === 'ac' && /^\w{16}$/.test(label) && !addons.has(label)) addons.set(label, { label, name: i.TITLE || label }) }
  return { name: base.info.TITLE, version, files, addons: [...addons.values()] }
}
