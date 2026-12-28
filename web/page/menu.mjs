// The menu before the game starts, and the dialogs it shares with the game (F2).
import { choose } from './choose.mjs'
import { controls } from './controls.mjs'
import { take, bring } from './saves.mjs'
import { QUALITY } from './stream.mjs'
import { load, save, languages, language, PICTURES } from './settings.mjs'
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

/** made: what the program here was made from (made_from.json), or null; served: the server has the game; live: what runs now, to tell it of changes.
 *  -> { chosen: a promise of { files, addons, online, context } once the user starts, options(): the dialog over the game, keep(line): for the messages, session } */
export function menu({ made, served, addons, live }) {
  const start = $('start'), can = made?.options ?? {}; start.hidden = false
  const mine = controls((s) => live.input?.change(s))
  bind('volume', 'volume'); bind('counter-on', 'counter'); const now = [bind('volume-now', 'volume', (s) => live.game?.volume(s.volume / 100)), bind('counter-now', 'counter', (s) => { $('counter').hidden = !s.counter })]
  $('language').append(...languages(made?.title).map(([c, name]) => new Option(name, c))); const speak = $('language'); speak.value = language(load().language, made?.title); speak.onchange = () => save({ language: speak.value })
  $('picture').append(...Object.keys(PICTURES).map((p) => new Option(NAMES[p], p))); $('quality').append(...Object.entries(QUALITY).map(([k, q]) => new Option(q[2], k)))
  for (const [id, key] of [['full', 'full'], ['intros', 'intros'], ['picture', 'picture'], ['rate', 'rate'], ['blur', 'blur'], ['event', 'event'], ['unlock', 'unlock'], ['quality', 'quality'], ['name', 'name']]) bind(id, key)
  for (const [id, have] of [['picture', can.picture], ['blur', can.blur], ['event', can.event], ['unlock', can.unlock]]) if (!have) { $(id).disabled = true; $(id).parentElement.title = 'This copy of the game was made without it: run web/build.py again' }
  for (const id of ['graphics', 'extras']) $(`${id}-open`).onclick = () => $(id).showModal()
  for (const b of document.querySelectorAll('dialog .done')) b.onclick = () => b.closest('dialog').close()
  $('controls-open').onclick = $('controls-now').onclick = mine.open; $('session-now').onclick = () => $('session').showModal()
  $('menu').onclick = () => location.reload()
  const say = (t) => { $('said').hidden = !t; $('said').textContent = t }
  $('save-out').onclick = async () => { try { const z = await take(); if (!z) return say('There are no saves in this browser yet.'); download(z, `ctr-saves-${new Date().toISOString().slice(0, 10)}.zip`); say('') } catch (e) { say(`The saves could not be exported: ${e.message}`) } }
  $('save-in').onclick = () => $('save-file').click()
  $('save-file').onchange = async () => { const f = $('save-file').files[0]; $('save-file').value = ''; if (!f || !confirm('Bring in the saves of this file? Those of the same name in this browser are replaced.')) return; try { say(`${await bring(f)} files brought in.`) } catch (e) { say(`The saves could not be brought in: ${e.message}`) } }
  const lines = []; let writing = 0; const last = (() => { try { return localStorage.getItem(LOG) } catch { return null } })()
  $('report').hidden = !last; $('report').onclick = () => download(new Blob([last], { type: 'text/plain' }), 'ctr-messages.txt')
  const chosen = new Promise((done) => {
    const play = $('play'), online = $('online'); let get = async () => ({ addons }), bad = !made
    const ready = (is) => { play.hidden = online.hidden = bad || !is }
    const go = async (session) => {
      const context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }), full = load().full ? document.documentElement.requestFullscreen().catch(() => {}) : null // both only while the page is being clicked
      play.disabled = online.disabled = true; const game = await get(); play.disabled = online.disabled = false; await full
      if (!game) { context.close(); return } start.hidden = true; done({ ...game, online: session, context })
    }
    play.onclick = () => go(false); online.onclick = () => $('session').showModal(); $('host').addEventListener('click', () => { if (!start.hidden) { $('session').close(); go(true) } })
    if (!made) { $('problem').hidden = false; $('problem').textContent = 'The program is not here yet. It has to be made once from your game, on this computer:\npython web/build.py <folder of your game>' }
    if (served) { ready(true); $('found').textContent = 'Your game is on this computer\'s server.' } else if (made) choose(made, ready).then((g) => { get = g })
    missing().then((no) => { if (no.length) { bad = true; ready(false); $('pick').hidden = true; $('problem').hidden = false; $('problem').textContent = `This browser cannot run the game. It lacks: ${no.join(', ')}. Use an up-to-date Chrome or Edge.` } })
  })
  return { chosen, options: () => { now.forEach((f) => f()); $('options').showModal() },
    keep: (line) => { lines.push(line); if (lines.length > 4000) lines.splice(0, 1000); clearTimeout(writing); writing = setTimeout(() => { try { localStorage.setItem(LOG, lines.join('\n')) } catch { /* not kept */ } }, 500) } }
}
