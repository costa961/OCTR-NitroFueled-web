// The menu before the game starts, and the dialogs it shares with the game (F9).
import { choose } from './choose.mjs'
import { controls } from './controls.mjs'
import { take, bring } from './saves.mjs'
import { here, forget, download as fetchGame } from './kept.mjs'
import { QUALITY } from './stream.mjs'
import { load, save, languages, language, PICTURES, SHAPES } from './settings.mjs'
const $ = (id) => document.getElementById(id), LOG = 'ctr-log'
const NAMES = { 720: '720p (slow graphics cards)', 900: '900p', 1080: '1080p (the game\'s own)', 1440: '1440p', 1620: '1620p' }

async function missing() {
  const no = []
  if (!crossOriginIsolated) no.push('cross-origin isolation (open the page with web/play.py, at 127.0.0.1)')
  if (!navigator.storage?.getDirectory) no.push('private file storage')
  if (!WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 1]))) no.push('64-bit WebAssembly memory')
  if (!navigator.gpu) no.push('WebGPU'); else { const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null); if (!a) no.push('a graphics card that WebGPU can use'); else for (const f of ['texture-compression-bc', 'depth32float-stencil8']) if (!a.features.has(f)) no.push(`${f} on this graphics card`) }
  return no
}
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000) }
/** a control and the setting it shows */
function bind(id, key, changed = () => {}) {
  const e = $(id), is = e.type === 'checkbox' ? 'checked' : 'value'; e[is] = load()[key]
  e.addEventListener(e.type === 'range' ? 'input' : 'change', () => changed(save({ [key]: typeof load()[key] === 'number' ? +e[is] : e[is] }))); return () => { e[is] = load()[key] }
}

/** the game on a server far from here: what this computer has of it, and all of it at once for who wants no wait in the game */
function remote(sizes, times, say) {
  const all = Object.values(sizes).reduce((a, b) => a + b, 0), gb = (n) => (n / 1e9).toFixed(1), get = $('far-get'), drop = $('far-drop'); let has = 0, coming = null
  const show = () => {
    $('far-has').textContent = `On this computer: ${gb(has)} of ${gb(all)} GB. The rest comes while you play, and is kept: a track takes longer the first time.`
    get.textContent = coming ? 'Stop the download' : 'Download the whole game'; get.hidden = has >= all; drop.hidden = !has || !!coming; $('far-bar').hidden = !coming; $('far-bar').value = has / all
  }
  const look = async () => { has = await here(sizes, times).catch(() => 0); show() }
  const stop = async () => { if (coming) await coming.stop() }
  get.onclick = async () => {
    if (coming) return stop()
    // the browser tells less room than there is (navigator.storage.estimate), so none is asked for first: a full disk stops it
    navigator.storage.persist?.(); say(''); coming = fetchGame(sizes, times, (n) => { has += n; show() }); show() // persist: the browser does not throw it away by itself
    try { await coming.done } catch (e) { say(`The download stopped: ${e.message}. What came is kept: start it again to go on.`) }
    coming = null; look()
  }
  drop.onclick = async () => { if (!confirm('Delete the copy of the game from this browser? Your saves stay.')) return; try { await forget() } catch (e) { say(`It could not be deleted: ${e.message}`) } look() }
  $('far-game').hidden = false; look(); return { stop }
}

/** made: what the program here was made from (made_from.json), or null; served: the server has the game; sizes, times: its files, when that server is far from here (else times is null); mods: { names, online } or null; live: what runs now, to tell it of changes.
 *  -> { chosen: a promise of { files, addons, online, context } once the user starts, options(): the dialog over the game, keep(line): for the messages, session } */
export function menu({ made, served, sizes, times, addons, server, mods, live }) {
  const start = $('start'), can = made?.options ?? {}; start.hidden = false
  const mine = controls((s) => live.input?.change(s))
  bind('volume', 'volume'); bind('counter-on', 'counter'); const now = [bind('volume-now', 'volume', (s) => live.game?.volume(s.volume / 100)), bind('counter-now', 'counter', (s) => { $('counter').hidden = !s.counter }), bind('coop-now', 'coop'), bind('turns-now', 'turns')]
  $('language').append(...languages(made?.title).map(([c, name]) => new Option(name, c))); const speak = $('language'); speak.value = language(load().language, made?.title); speak.onchange = () => save({ language: speak.value })
  $('picture').append(...Object.keys(PICTURES).map((p) => new Option(NAMES[p], p))); $('shape').append(...Object.keys(SHAPES).map((p) => new Option(p === 'auto' ? 'My screen\'s' : p, p))); $('quality').append(...Object.entries(QUALITY).map(([k, q]) => new Option(q[2], k)))
  for (const [id, key] of [['full', 'full'], ['intros', 'intros'], ['picture', 'picture'], ['shape', 'shape'], ['rate', 'rate'], ['blur', 'blur'], ['event', 'event'], ['unlock', 'unlock'], ['quality', 'quality'], ['name', 'name'], ['coop', 'coop'], ['turns', 'turns'], ['own', 'own']]) bind(id, key)
  for (const [id, have] of [['picture', can.picture], ['shape', can.picture?.includes(3)], ['blur', can.blur], ['event', can.event], ['unlock', can.unlock], ['coop', can.coop], ['coop-now', can.coop], ['turns', can.coop], ['turns-now', can.coop], ['own', can.coop && can.picture?.includes(3)]]) if (!have) { $(id).disabled = true; $(id).parentElement.title = 'This copy of the game was made without it: run web/build.py again' }
  $('net-row').hidden = !server || mods?.online === false
  if (mods) { $('mods').hidden = false; $('mods').textContent = `Mods: ${mods.names.join(', ')}.${server && !mods.online ? ' One of them is for playing alone: the game\'s online mode is off.' : ''}` }
  if (server) {
    const known = () => { const s = load(); $('nick').parentElement.hidden = !s.net; $('nick').setCustomValidity(/^[A-Za-z0-9_-]{3,16}$/.test(s.nick) ? '' : '3 to 16 letters, digits, _ or -') }
    bind('net', 'net', known); bind('nick', 'nick', known); known()
  }
  for (const id of ['graphics', 'extras']) $(`${id}-open`).onclick = () => $(id).showModal()
  for (const b of document.querySelectorAll('dialog .done')) b.onclick = () => b.closest('dialog').close()
  $('controls-open').onclick = $('controls-now').onclick = mine.open; $('session-now').onclick = () => $('session').showModal()
  $('menu').onclick = () => location.reload()
  const say = (t) => { $('said').hidden = !t; $('said').textContent = t }
  $('save-out').onclick = async () => { try { const z = await take(); if (!z) return say('There are no saves in this browser yet.'); download(z, `ctr-saves-${new Date().toISOString().slice(0, 10)}.zip`); say('') } catch (e) { say(`The saves could not be exported: ${e.message}`) } }
  $('save-in').onclick = () => $('save-file').click()
  $('save-file').onchange = async () => { const f = $('save-file').files[0]; $('save-file').value = ''; if (!f || !confirm('Bring in the saves of this file? Those of the same name in this browser are replaced.')) return; try { say(`${await bring(f)} files brought in.`) } catch (e) { say(`The saves could not be brought in: ${e.message}`) } }
  const lines = []; let writing = 0; const last = (() => { try { return localStorage.getItem(LOG) } catch { return null } })()
  const head = `${new Date().toISOString()} ${navigator.userAgent}\n${location.origin}\n\n`, told = () => head + lines.join('\n')
  const write = () => { clearTimeout(writing); writing = 0; if (lines.length) try { localStorage.setItem(LOG, told()) } catch { /* not kept */ } }; addEventListener('pagehide', write)
  $('logs').onclick = $('logs-now').onclick = () => download(new Blob([`===== the last time =====\n${last ?? '(nothing kept)'}\n\n===== this time =====\n${told()}\n`], { type: 'text/plain' }), `ctr-logs-${new Date().toISOString().slice(0, 16).replace(':', '')}.txt`)
  const far = served && times && made ? remote(sizes, times, say) : null
  const chosen = new Promise((done) => {
    const play = $('play'), online = $('online'); let get = async () => ({ addons }), bad = !made
    const ready = (is) => { play.hidden = online.hidden = bad || !is }
    const go = async (session) => {
      if (!$('net-row').hidden && load().net && !$('nick').reportValidity()) return
      const context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }), full = load().full ? document.documentElement.requestFullscreen().catch(() => {}) : null // both only while the page is being clicked
      play.disabled = online.disabled = true; const game = await get(); await far?.stop(); play.disabled = online.disabled = false; await full
      if (!game) { context.close(); return } start.hidden = true; done({ ...game, online: session, context })
    }
    play.onclick = () => go(false); online.onclick = () => $('session').showModal(); $('host').addEventListener('click', () => { if (!start.hidden) { $('session').close(); go(true) } })
    if (!made) { $('problem').hidden = false; $('problem').textContent = 'The program is not here yet. It has to be made once from your game, on this computer:\npython web/build.py <folder of your game>' }
    if (served) { ready(true); $('found').textContent = far ? 'Your game is on your own server.' : 'Your game is on this computer\'s server.' } else if (made) choose(made, ready).then((g) => { get = g })
    missing().then((no) => { if (no.length) { bad = true; ready(false); $('pick').hidden = true; $('problem').hidden = false; $('problem').textContent = `This browser cannot run the game. It lacks: ${no.join(', ')}. Use an up-to-date Chrome or Edge.` } })
  })
  return { chosen, options: () => { now.forEach((f) => f()); $('options').showModal() },
    keep: (line) => { lines.push(line); if (lines.length > 4000) lines.splice(200, 1000); writing ||= setTimeout(write, 500) } }
}
