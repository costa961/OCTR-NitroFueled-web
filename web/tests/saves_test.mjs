// The saves' .zip files: what zip() writes unzip() reads, a packed one too, and a damaged one is refused.   node web/tests/saves_test.mjs
import assert from 'node:assert'
import zlib from 'node:zlib'
import { zip, unzip } from '../page/saves.mjs'
import { numbers } from '../page/settings.mjs'
const files = [['savedata/1/CUSA/a b/été.bin', new Uint8Array([1, 2, 3])], ['savedata/1/CUSA/empty', new Uint8Array(0)], ['trophies.bin', crypto.getRandomValues(new Uint8Array(60000))]]
const blob = zip(files); assert.deepEqual(await unzip(blob), files)
// the same, deflated as other tools do
const text = Buffer.from('the same words, the same words, the same words'), packed = zlib.deflateRawSync(text), one = Buffer.from(await zip([['x', new Uint8Array(text)]]).arrayBuffer())
const local = one.subarray(0, 31), rest = one.subarray(31 + text.length); local.writeUInt16LE(8, 8); local.writeUInt32LE(packed.length, 18); rest.writeUInt16LE(8, 10); rest.writeUInt32LE(packed.length, 20); rest.writeUInt32LE(31 + packed.length, rest.length - 6)
assert.equal(Buffer.from((await unzip(new Blob([local, packed, rest])))[0][1]).toString(), text.toString())
const bad = new Uint8Array(await blob.arrayBuffer()); bad[60] ^= 1; await assert.rejects(unzip(new Blob([bad])), /damaged/); await assert.rejects(unzip(new Blob(['no'])), /not a .zip/)
// what the program is told
const made = { title: 'CUSA14876', options: { blur: [1], unlock: [1], event: [1, 2], picture: [1, 2, 3] } }, all = { language: 'it', rate: 30, blur: false, unlock: true, event: '2', picture: '720' }
assert.deepEqual([...numbers(all, made)].slice(0, 6), [5, 2, 1, 1, 2, 1]); assert.equal(new Float32Array(numbers(all, made).buffer)[6], Math.fround(2 / 3)); assert.equal(numbers(all, made)[9], 1)
assert.deepEqual([...numbers(all, { title: 'CUSA13795' })].slice(1), [2, ...Array(14).fill(0)])
console.log('saves and settings: all good')
