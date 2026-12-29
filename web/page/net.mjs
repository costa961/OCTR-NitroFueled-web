// The program's network (web/recomp/boot_net.h), for the game's own online mode: a worker between the program's sockets, in
// its memory, and one WebSocket to the server this page came from (web/tools/online.py). Each message is what it is (1 byte),
// the socket's id (4 bytes), then what goes with it; addresses are as the network writes them.
const HELLO = 0, CONNECTED = 1, DATA = 2, ENDED = 3, BOUND = 4, DATAGRAM = 5, ANSWER = 6, NEWS = 7 // from the server
const TO_CONNECT = 1, TO_BIND = 4, TO_GO_ON = 7 // from the program; the others are for the server only
const OPEN = 2, CLOSED = 3, REFUSED = 4, RING = 1 << 18, OUT = 1 << 20, MOST = (1 << 17) - 1

/** the program's side: memory, and where network() put its table */
export function wires(memory, at) {
  const buffer = memory.buffer, place = (p) => Number(new BigUint64Array(buffer, p, 1)[0])
  const net = new Int32Array(buffer, at, 6), out = new Uint8Array(buffer, place(at + 32), OUT), sockets = place(at + 40), asked = place(at + 48), news = place(at + 88)
  const stir = () => { Atomics.add(net, 3, 1); Atomics.notify(net, 3) }
  const socket = (id) => { const s = new Int32Array(buffer, sockets + 64 * (id & 255), 14); return Atomics.load(s, 0) && s[1] === id ? s : null }
  let told = 0
  const waiting = new Map() // id -> {parts, ended}: what came for a socket whose ring was full
  const room = (s) => RING - ((Atomics.load(s, 6) - Atomics.load(s, 7)) >>> 0)
  const put = (s, bytes) => {
    const ring = new Uint8Array(buffer, place(s.byteOffset + 56), RING), w = s[6] >>> 0, k = w & (RING - 1), first = Math.min(bytes.length, RING - k)
    ring.set(bytes.subarray(0, first), k); ring.set(bytes.subarray(first), 0); Atomics.store(s, 6, (w + bytes.length) | 0)
  }
  function goOn(id) {
    const s = socket(id), q = waiting.get(id); if (!q) return; if (!s) return waiting.delete(id)
    Atomics.store(s, 8, 1) // before looking: whoever reads after this asks again
    while (q.parts.length) { const b = q.parts[0], n = Math.min(room(s), b.length); if (!n) break; put(s, b.subarray(0, n)); if (n < b.length) q.parts[0] = b.subarray(n); else q.parts.shift() }
    if (!q.parts.length) { waiting.delete(id); Atomics.store(s, 8, 0); if (q.ended) Atomics.store(s, 3, CLOSED) }
    stir()
  }
  return {
    net, goOn,
    signIn({ ip, server, account, name }) {
      net[4] = new Int32Array(Uint8Array.from(ip).buffer)[0]; net[5] = new Int32Array(Uint8Array.from(server).buffer)[0]
      new BigUint64Array(buffer, at + 24, 1)[0] = BigInt(account); new Uint8Array(buffer, at + 56, 32).fill(0).set(new TextEncoder().encode(name).subarray(0, 16)); Atomics.store(net, 0, 1)
    },
    /** one after the other what the program wants, for ever: does(what, id, bytes) */
    async each(does) {
      const read = (from, n) => { const b = new Uint8Array(n), k = from & (OUT - 1), first = Math.min(n, OUT - k); b.set(out.subarray(k, k + first)); b.set(out.subarray(0, n - first), first); return b }
      for (;;) {
        const w = Atomics.load(net, 1), r = net[2]
        if (w === r) { const x = Atomics.waitAsync(net, 1, w); if (x.async) await x.value; continue }
        const [n, what, id] = new Uint32Array(read(r >>> 0, 12).buffer), bytes = read((r + 12) >>> 0, n); Atomics.store(net, 2, (r + 12 + n) | 0); does(what, id, bytes)
      }
    },
    came(what, id, b) {
      const v = new DataView(b.buffer, b.byteOffset, b.length)
      if (what === ANSWER) {
        const q = asked + 288 * (id & 31), a = new Int32Array(buffer, q, 6), round = v.getInt32(0, true); if (Atomics.load(a, 1) !== round) return // it waits no more
        const body = b.subarray(6, 6 + MOST); new Uint8Array(buffer, place(q + 24), body.length).set(body); a[2] = v.getUint16(4, true); a[3] = body.length; a[4] = 0; Atomics.compareExchange(a, 1, round, 1); return stir()
      }
      const s = socket(id); if (!s) return
      if (what === DATA) { if (!waiting.has(id) && b.length <= room(s)) put(s, b); else { if (!waiting.has(id)) waiting.set(id, { parts: [] }); waiting.get(id).parts.push(b); return goOn(id) } }
      else if (what === ENDED) { if (waiting.has(id)) { waiting.get(id).ended = true; return } Atomics.store(s, 3, CLOSED) }
      else if (what === CONNECTED) { if (!b[0]) s[5] = 61; Atomics.store(s, 3, b[0] ? OPEN : REFUSED) }
      else if (what === BOUND) { s[9] = v.getInt32(0, true); s[10] = v.getUint16(4, true); Atomics.store(s, 3, OPEN) }
      else if (what === DATAGRAM) { const d = new Uint8Array(6 + b.length), h = new DataView(d.buffer); h.setUint32(0, b.length - 6, true); d.set(b.subarray(0, 6), 4); d.set(b.subarray(6), 12); if (d.length <= room(s)) put(s, d) } // no room: lost, as a datagram may be
      stir()
    },
    /** what happened to a friend: 1 new, 2 came or left, 3 this player takes their invitation */
    news(what, { name, account }) {
      const p = news + 40 * (told & 15), a = new Int32Array(buffer, p, 2); if (Atomics.load(a, 0)) return // the program does not look
      a[1] = what; new BigUint64Array(buffer, p + 8, 1)[0] = BigInt(account); new Uint8Array(buffer, p + 16, 24).fill(0).set(new TextEncoder().encode(name).subarray(0, 16)); Atomics.store(a, 0, 1); ++told
    },
    /** the line is gone: every socket ends */
    lost() { waiting.clear(); for (let k = 0; k < 64; ++k) { const s = new Int32Array(buffer, sockets + 64 * k, 14); if (Atomics.load(s, 0) && s[3] && s[3] !== CLOSED) { s[5] = 54; Atomics.store(s, 3, s[2] ? CLOSED : REFUSED) } } stir() },
    refuse(id) { const s = socket(id); if (s) { s[5] = 61; Atomics.store(s, 3, REFUSED); stir() } },
  }
}

if (typeof WorkerGlobalScope !== 'undefined' && self.name === 'net') self.onmessage = async ({ data: { memory, module, name, key, url } }) => {
  const say = (log) => postMessage({ log }), env = { memory }
  for (const i of WebAssembly.Module.imports(module)) if (i.kind === 'function') env[i.name] = Math[i.name] ?? (() => {})
  const { exports: x } = await WebAssembly.instantiate(module, { env }); x.__stack_pointer.value = 0x03f00000n // as the first thread, which has not started
  const w = wires(memory, Number(x.network())); self.onmessage = ({ data }) => w.news(3, data.join);  let line = null, wait = 1000, first = true
  const ready = () => { if (first) postMessage({ ready: true }); first = false }
  function dial() {
    const s = new WebSocket(`${url}?name=${encodeURIComponent(name)}&key=${encodeURIComponent(key)}`); s.binaryType = 'arraybuffer'; let refused = false
    s.onmessage = ({ data }) => {
      const b = new Uint8Array(data), id = new DataView(data).getUint32(1, true); if (b[0] === NEWS) { const n = JSON.parse(new TextDecoder().decode(b.subarray(5))); return id === 3 ? postMessage({ invited: n }) : w.news(id, n) }
      if (b[0] !== HELLO) return w.came(b[0], id, b.subarray(5))
      const hello = JSON.parse(new TextDecoder().decode(b.subarray(5))); if (hello.refused) { refused = true; say(`net: ${hello.refused}`); postMessage({ online: hello.refused }); return ready() }
      line = s; wait = 1000; w.signIn(hello); say(`net: online as ${hello.name}`); postMessage({ online: true }); ready()
    }
    s.onclose = () => { if (line) { line = null; w.lost(); say('net: the line is gone') } if (refused) return; if (first) { postMessage({ online: 'The online server does not answer: the game starts offline.' }); return ready() } setTimeout(dial, wait); wait = Math.min(wait * 2, 15000) }
  }
  dial(); setTimeout(() => { if (first) { say('net: no answer yet'); ready() } }, 8000)
  await w.each((what, id, bytes) => {
    if (what === TO_GO_ON) return w.goOn(id)
    if (!line) { if (what === TO_CONNECT || what === TO_BIND) w.refuse(id); return }
    const m = new Uint8Array(5 + bytes.length); m[0] = what; new DataView(m.buffer).setUint32(1, id, true); m.set(bytes, 5); line.send(m)
  })
}
