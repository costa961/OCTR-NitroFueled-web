// Online sessions: one game, the host's. Its page sends the picture and the sound to up to three friends' browsers over
// WebRTC, and their controllers come back on a data channel and are players of the host's split screen. A friend runs
// nothing of the game. The server (web/tools/sessions.py) only introduces the browsers.
// For little delay: H.264 first (made by the graphics card), no buffer kept by the friend beyond what the browser needs,
// and a controller channel that never sends an old state again.
import { nothing, bytes } from './input.mjs'
export const QUALITY = { 540: [540, 3e6, '540p, 3 Mbit/s for each friend (slow upload)'], 720: [720, 6e6, '720p, 6 Mbit/s for each friend'], 1080: [1080, 12e6, '1080p, 12 Mbit/s for each friend (fast upload)'] }
const PAD_BYTES = 14, STALLED = 500

const door = (what) => new URL(`stream/${what}`, location.href) // next to the page: a server may have the friends' one in a folder (web/deploy)
const post = async (what, body) => { const r = await fetch(door(what), { method: 'POST', body: JSON.stringify(body) }); if (!r.ok && r.status !== 410 && r.status !== 503) throw new Error(`the session service answered ${r.status}`); return r.json() }
/** the messages for a key, one after the other, until close() */
function mail(key, on, lost) {
  let open = true, failures = 0
  ;(async () => {
    while (open) {
      try {
        const r = await fetch(door(`next?key=${encodeURIComponent(key)}`)); if (r.status === 410) { if (open) lost(); return } if (!r.ok) throw 0
        failures = 0; for (const m of await r.json()) if (open) await on(m)
      } catch { if (++failures > 20) { if (open) lost(); return } await new Promise((r) => setTimeout(r, 1000)) }
    }
  })()
  const leave = () => navigator.sendBeacon(door('leave'), JSON.stringify({ key })); addEventListener('pagehide', leave)
  return { send: (data, to) => post('send', { key, to, data }).catch(() => {}), close: () => { if (open) { open = false; removeEventListener('pagehide', leave); leave() } } }
}

/** stereo at music quality: a call's sound is mono */
function stereo(sdp) {
  const m = /a=rtpmap:(\d+) opus\/48000\/2/i.exec(sdp); if (!m) return sdp
  return sdp.replace(new RegExp(`a=fmtp:${m[1]} ([^\\r\\n]*)`), (_, p) => `a=fmtp:${m[1]} ${p.split(';').filter((x) => !/^(stereo|sprop-stereo|maxaveragebitrate)=/.test(x)).concat('stereo=1', 'sprop-stereo=1', 'maxaveragebitrate=128000').join(';')}`)
}
function prefer(transceiver) {
  const codecs = RTCRtpSender.getCapabilities?.('video')?.codecs, rank = (c) => (/h264/i.test(c.mimeType) ? (/packetization-mode=1/.test(c.sdpFmtpLine ?? '') ? 0 : 1) : /vp8/i.test(c.mimeType) ? 2 : 3)
  try { transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b))) } catch { /* the browser's own order */ }
}
/** addresses that come before the description they belong to wait for it */
const addresses = (pc) => { const early = []; return { add: (c) => { if (!c) return; if (pc.remoteDescription) return pc.addIceCandidate(c).catch(() => {}); early.push(c) }, described: () => Promise.all(early.splice(0).map((c) => pc.addIceCandidate(c).catch(() => {}))) } }
async function numbers(pc, last, out) { // what the connection does, as a line of text
  let ping = 0, video = null, codec = ''; const report = await pc.getStats()
  report.forEach((r) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') ping = Math.round((r.currentRoundTripTime ?? 0) * 1000); if (r.type === (out ? 'outbound-rtp' : 'inbound-rtp') && r.kind === 'video') video = r })
  if (!video) return ''
  codec = report.get(video.codecId)?.mimeType.replace(/^video\//i, '') ?? ''
  const sent = (out ? video.bytesSent : video.bytesReceived) ?? 0, t = performance.now(), rate = last.t ? (sent - last.sent) * 8 / (t - last.t) / 1000 : 0; last.sent = sent; last.t = t
  return `ping ${ping} ms · ${video.frameWidth ?? 0}x${video.frameHeight ?? 0}, ${Math.round(video.framesPerSecond ?? 0)} fps, ${rate.toFixed(1)} Mbit/s ${codec}`
}

/** canvas: the game's; track(height): its picture as a video track, if there is a better way than capturing the canvas; sound: a MediaStream; pads: input.mjs's input(). -> { code, friends(): lines of text, count(), close() } */
export async function host({ name, canvas, track, sound, quality, rate = 60, pads, log, changed = () => {} }) {
  const [height, bits] = QUALITY[quality] ?? QUALITY[720], drawn = track?.(height), video = drawn ?? canvas.captureStream(rate).getVideoTracks()[0]
  if (!video) throw new Error('this browser cannot send the picture of the game')
  video.contentHint = 'motion'
  const me = await post('host', { name }); if (me.refused) { video.stop(); throw new Error(me.refused) }
  const friends = new Map(); let over = ''
  const drop = (id, why) => { const f = friends.get(id); if (!f) return; friends.delete(id); f.pc.close(); if (f.player > 0) pads.leave(id); log(`session: ${f.name} is gone (${why})`); changed() }
  async function tune(pc) {
    const sender = pc.getSenders().find((s) => s.track?.kind === 'video'), p = sender?.getParameters(); if (!p?.encodings?.length) return
    const e = p.encodings[0], scale = drawn ? 1 : Math.max(1, canvas.height / height); if (e.maxBitrate === bits && Math.abs((e.scaleResolutionDownBy ?? 1) - scale) < 0.01) return
    e.maxBitrate = bits; e.maxFramerate = rate; e.scaleResolutionDownBy = scale; p.degradationPreference = 'maintain-framerate'
    try { await sender.setParameters(p) } catch (e) { log(`session: the picture's size was refused: ${e.message}`) }
  }
  async function welcome({ id, name }) {
    const pc = new RTCPeerConnection({ iceServers: me.iceServers }), channel = pc.createDataChannel('pad', { ordered: false, maxRetransmits: 0 }), f = { name, pc, channel, player: 0, seen: 0, order: -1, text: 'connecting…', last: {}, ice: addresses(pc) }
    friends.set(id, f); channel.binaryType = 'arraybuffer'; log(`session: ${name} is coming in`); changed()
    prefer(pc.addTransceiver(video, { direction: 'sendonly' })); for (const t of sound.getAudioTracks()) pc.addTransceiver(t, { direction: 'sendonly' })
    channel.onopen = () => {
      f.player = pads.join(id, name); f.text = f.player > 0 ? '' : 'watching: there are four players already'; channel.send(JSON.stringify({ player: f.player + 1 })); changed() }
    channel.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer) || data.byteLength !== PAD_BYTES || f.player < 1) return
      const v = new DataView(data), order = v.getUint32(0, true); if (order <= f.order) return // overtaken by a newer one
      f.order = order; f.seen = performance.now(); pads.state(id, [v.getUint32(4, true), [8, 9, 10, 11].map((k) => v.getUint8(k)), [v.getUint8(12), v.getUint8(13)]]) }
    pc.onicecandidate = ({ candidate }) => box.send({ candidate: candidate?.toJSON() ?? null }, id)
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'connected') tune(pc); if (pc.connectionState === 'failed') drop(id, 'no direct way between the two networks') }
    const offer = await pc.createOffer(); await pc.setLocalDescription({ type: 'offer', sdp: stereo(offer.sdp) }); box.send({ sdp: pc.localDescription.toJSON() }, id)
  }
  const box = mail(me.key, async (m) => {
    try {
      if (m.t === 'guest') await welcome(m); else if (m.t === 'left') drop(m.id, 'left')
      else if (m.t === 'signal') { const f = friends.get(m.from); if (!f) return; if (m.data?.sdp) { await f.pc.setRemoteDescription(m.data.sdp); await f.ice.described() } else f.ice.add(m.data?.candidate) }
    } catch (e) { log(`session: ${e.message}`) }
  }, () => { over = 'The server ended the session: friends who are here stay, no one else can come in.'; changed() })
  const timer = setInterval(async () => {
    for (const [id, f] of friends) {
      if (f.seen && performance.now() - f.seen > STALLED) { pads.state(id, null); f.seen = 0 } // their connection stalls: let the buttons go
      if (f.pc.connectionState !== 'connected') continue
      tune(f.pc); try { const t = await numbers(f.pc, f.last, true); f.stats = t } catch { /* closed meanwhile */ }
    }
    changed()
  }, 1000)
  return {
    code: me.code, count: () => friends.size, connections: () => [...friends.values()].map((f) => f.pc),
    friends: () => [...(over ? [over] : []), ...[...friends.values()].map((f) => `${f.player > 0 ? `Player ${f.player + 1}: ` : ''}${f.name}${f.text ? `, ${f.text}` : ''}${f.stats ? ` (${f.stats})` : ''}`)],
    /** a message to each friend's page */
    tell: (m) => { for (const f of friends.values()) if (f.channel.readyState === 'open') f.channel.send(JSON.stringify(m)) },
    close: () => { clearInterval(timer); for (const id of [...friends.keys()]) drop(id, 'the session is over'); box.close(); video.stop() } }
}

/** mine: input.mjs's devices(). say(text), stats(text). -> { close() } */
export async function join({ code, name, video, mine, say, stats }) {
  const me = await post('join', { code, name }); if (me.refused) throw new Error(me.refused)
  let pc = null, channel = null, way = null, over = false, who = ''; const last = {}; say(`Waiting for ${me.host}'s game…`)
  const box = mail(me.key, async (m) => {
    if (m.t === 'left') { over = true; pc?.close(); say(`${me.host} ended the session.`); return }
    if (m.t !== 'signal') return
    if (!m.data?.sdp) return way ? way.add(m.data?.candidate) : undefined
    pc = new RTCPeerConnection({ iceServers: me.iceServers }); way = addresses(pc); const media = new MediaStream(); video.srcObject = media
    pc.ontrack = ({ track, receiver }) => { media.addTrack(track); try { receiver.jitterBufferTarget = 0 } catch { /* the browser decides */ } video.play().catch(() => { video.muted = true; video.play(); say('Click the picture for the sound.') }) }
    pc.ondatachannel = (e) => { channel = e.channel; channel.binaryType = 'arraybuffer'; channel.onmessage = ({ data }) => { const { player, say: text } = JSON.parse(data); if (player !== undefined) who = player > 1 ? `You are player ${player} in ${me.host}'s game.` : 'The game has four players already: you are watching.'; say([who, text].filter(Boolean).join('\n')) } }
    pc.onicecandidate = ({ candidate }) => box.send({ candidate: candidate?.toJSON() ?? null })
    pc.onconnectionstatechange = () => { if (over) return; if (pc.connectionState === 'failed') say(`There is no direct way between your network and ${me.host}'s: the server needs a relay (TURN).`); if (pc.connectionState === 'disconnected') say('The connection is stalling…') }
    await pc.setRemoteDescription(m.data.sdp); await way.described()
    const answer = await pc.createAnswer(); await pc.setLocalDescription({ type: 'answer', sdp: stereo(answer.sdp) }); box.send({ sdp: pc.localDescription.toJSON() })
  }, () => { if (!over && pc?.connectionState !== 'connected') say('The server ended the session.') })
  const buffer = new ArrayBuffer(PAD_BYTES), v = new DataView(buffer); let order = 0, sent = 0
  const send = () => {
    sent = performance.now(); if (channel?.readyState !== 'open' || channel.bufferedAmount > 4 * PAD_BYTES) return
    const s = mine.keyboard(nothing()), g = navigator.getGamepads().find((g) => g?.connected); if (g) mine.pad(g, s)
    const [buttons, sticks, triggers] = bytes(s); v.setUint32(0, ++order, true); v.setUint32(4, buttons, true); [...sticks, ...triggers].forEach((b, i) => v.setUint8(8 + i, b)); channel.send(buffer)
  }
  let frame = requestAnimationFrame(function each() { send(); frame = requestAnimationFrame(each) })
  const timers = [setInterval(() => { if (performance.now() - sent > 16) send() }, 8), setInterval(async () => { if (pc?.connectionState === 'connected') stats(await numbers(pc, last, false).catch(() => '')) }, 1000)]
  return { close: () => { over = true; cancelAnimationFrame(frame); timers.forEach(clearInterval); pc?.close(); box.close() } }
}
