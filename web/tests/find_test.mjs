// node web/tests/find_test.mjs     the page's search for the game, on made-up folders
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { find } from '../page/find.mjs'
function sfo(values) {
  const names = Object.keys(values), e = new TextEncoder(), keys = 20 + 16 * names.length, all = names.join('\0') + '\0', data = keys + all.length, out = [], b = Buffer.alloc(data)
  b.writeUInt32LE(0x46535000, 0); b.writeUInt32LE(0x101, 4); b.writeUInt32LE(keys, 8); b.writeUInt32LE(data, 12); b.writeUInt32LE(names.length, 16); b.write(all, keys, 'latin1')
  let k = 0, d = 0; names.forEach((n, i) => { const v = e.encode(values[n] + '\0'), r = 20 + 16 * i; b.writeUInt16LE(k, r); b.writeUInt16LE(0x204, r + 2); b.writeUInt32LE(v.length, r + 4); b.writeUInt32LE(v.length, r + 8); b.writeUInt32LE(d, r + 12); k += n.length + 1; d += v.length; out.push(v) })
  return Buffer.concat([b, ...out])
}
const pkg = (info) => { const s = sfo(info), b = Buffer.alloc(0x1000 + 32); b.writeUInt32BE(0x7f434e54, 0); b.writeUInt32BE(1, 0x10); b.writeUInt32BE(0x1000, 0x18); b.writeUInt32BE(0x1000, 0x1000); b.writeUInt32BE(0x1020, 0x1010); b.writeUInt32BE(s.length, 0x1014); return Buffer.concat([b, s]) }
const info = (CATEGORY, APP_VER, more) => ({ CATEGORY, APP_VER, TITLE_ID: 'TEST00001', TITLE: 'A game', ...more }), add = (id, l) => ({ CATEGORY: 'ac', TITLE_ID: id, TITLE: l, CONTENT_ID: `XX0000-${id}_00-${l}` })
const base = { 'g/base/eboot.bin': 'old', 'g/base/sce_sys/param.sfo': sfo(info('gd', '01.00')), 'g/base/archives/a.pak': 'base a', 'g/base/archives/b.pak': 'base b' }
const update = { 'g/up/eboot.bin': 'new', 'g/up/sce_sys/param.sfo': sfo(info('gp', '01.21')), 'g/up/archives/A.pak': 'update a' }
const made = { title: 'TEST00001', eboot: createHash('sha256').update('new').digest('hex') }, go = (f) => find(Object.entries(f).map(([p, d]) => [p, new Blob([d])]), made)
const g = await go({ ...base, ...update, 'g/dlc/x/sce_sys/param.sfo': sfo(add('TEST00001', 'ADDON00000000001')), 'g/dlc/y.pkg': pkg(add('TEST00001', 'ADDON00000000002')), 'g/dlc/again.pkg': pkg(add('TEST00001', 'ADDON00000000001')), 'g/dlc/z.pkg': pkg(add('OTHER0001', 'ADDON00000000003')), 'g/dlc/bad.pkg': 'nothing' })
assert.equal(g.version, '01.21'); assert.deepEqual(g.addons.map((a) => a.label).sort(), ['ADDON00000000001', 'ADDON00000000002'])
assert.equal(await g.files.get('archives/A.pak').text(), 'update a'); assert.equal(g.files.has('archives/a.pak'), false); assert.equal(await g.files.get('archives/b.pak').text(), 'base b')
await assert.rejects(go(base), /without its update/); await assert.rejects(go(update), /No base game/); await assert.rejects(go({}), /No base game/)
await assert.rejects(go({ ...base, ...update, 'g/up/eboot.bin': 'patched' }), /another copy/)
console.log('OK')
