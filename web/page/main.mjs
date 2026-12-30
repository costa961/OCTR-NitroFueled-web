// The page: the menu, then the game. For tests: ?test=seconds (no menu when the server has the game; pictures of what the game shows
// go to out/page, and the page says DONE at the end), &set={"language":"it"} settings for this run, &press=8:cross,12:down buttons held for a moment then
import { start } from './game.mjs'
import { input, BUTTONS, ACTIONS, typing, fullscreen } from './input.mjs'
import { menu } from './menu.mjs'
import { session } from './session.mjs'
import { adventure } from './coop.mjs'
import { load, save, numbers, shaped, INTROS } from './settings.mjs'
const $ = (id) => document.getElementById(id), q = new URLSearchParams(location.search), box = $('log'), lines = [], t0 = performance.now(), live = {}
let keep = () => {}
const log = (t) => { if (t.startsWith('frame ')) $('wait').hidden = true; const line = `[${((performance.now() - t0) / 1000).toFixed(1)}] ${t}`; console.log(line); keep(line); lines.push(t); if (lines.length > 14) lines.shift(); box.textContent = lines.join('\n') }
const send = (name, body) => fetch(`/save?name=${name}`, { method: 'POST', body })
/** the program wants a text: a field over the picture. Answers the text, or null */
const ask = (title, text, most, signal) => new Promise((done) => {
  const d = $('ask'), field = $('words'); let free = false
  d.querySelector('label').textContent = title || 'Text'; field.maxLength = most; field.value = text; d.returnValue = ''; d.showModal(); field.focus(); field.select()
  d.querySelector('.other').onclick = () => d.close(''); signal.onabort = () => d.close('')
  const pads = setInterval(() => { // what is still pressed from before does not count
    const on = [0, 1].map((k) => navigator.getGamepads().some((g) => g?.buttons[k]?.pressed)); if (!on[0] && !on[1]) free = true; else if (free) d.close(on[0] ? 'ok' : '')
  }, 50)
  d.onclose = () => { clearInterval(pads); done(d.returnValue ? field.value : null) }
})
/** the keys as they are now, for the help */
function help() {
  const s = load(), key = (n) => (s.keys[n] ?? ACTIONS.find((a) => a[0] === n)[2]).replace(/^Key|^Digit/, '').replace('ArrowLeft', '←').replace('ArrowRight', '→').replace('Escape', 'Esc')
  $('keys').replaceChildren('Controller: any the browser knows. Keyboard: ', ...[[['cross'], 'accelerate / confirm'], [['left', 'right'], 'steer'], [['l1', 'r1'], 'jump and drift'], [['circle'], 'use item / back'], [['square'], 'brake'], [['options'], 'pause']].flatMap(([names, what]) => [...names.flatMap((n) => { const k = document.createElement('kbd'); k.textContent = key(n); return [k, ' '] }), `${what}\u2002`]))
}
addEventListener('error', (e) => log(`page: ${e.message} (${e.filename}:${e.lineno})`)); addEventListener('unhandledrejection', (e) => log(`page: ${e.reason?.stack ?? e.reason}`))
async function run() {
  // the local server's copy of the game, when it was given one; or a folder chosen here
  const json = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null), test = q.has('test')
  const [list, made, addons, times, server, mods] = await Promise.all([json('/list'), json('/out/boot/made_from.json'), json('/addons'), json('/times'), json('/online'), json('/mods')]), served = Object.keys(list ?? {}).length > 0
  if (test && q.has('set')) save(JSON.parse(q.get('set')))
  box.hidden = true; const m = menu({ made, served, sizes: list, times, addons: addons ?? [], server, mods, live }); keep = m.keep
  const { files, addons: owned, online, context } = served && test && !q.has('menu') ? (($('start').hidden = true), { addons: addons ?? [] }) : await m.chosen
  help(); $('help').hidden = false; box.hidden = !test; const s = load(); s.each ||= !!online && s.own // for two, each with their own picture
  const silent = (is) => { box.hidden = !is; log(is ? 'The game has not answered for half a minute. If it stays like this, reload the page: what the game had saved is kept.' : 'The game answers again.') }
  let before = 0, at = 0; $('counter').hidden = !s.counter
  const shown = (n) => { const t = performance.now(); if (at) $('counter').textContent = `${Math.round((n - before) * 1000 / (t - at))} FPS`; before = n; at = t }
  // the game's own online mode: this browser is known by a word of its own, so that a page loaded anew takes its name back
  const net = server && s.net && s.nick && mods?.online !== false ? { trusted: server.key, name: s.nick, key: s.word || save({ word: crypto.randomUUID() }).word } : null
  let hiding = 0, accept = null
  const notice = (text, seconds, yes) => {
    const n = $('notice'), button = (name, does, kind) => { const b = document.createElement('button'); b.textContent = name; b.className = kind; b.onclick = () => { n.hidden = true; accept = null; does?.(); b.blur() }; return b }
    n.replaceChildren(text); accept = yes; if (yes) n.append(button('Join (J)', yes, ''), button('Not now', null, 'other')); n.hidden = false; clearTimeout(hiding); hiding = setTimeout(() => { n.hidden = true; accept = null }, seconds * 1000)
  }
  const signed = (is) => { if (is !== true) notice(is, 15) }
  const invited = (from) => notice(`${from.name} invites you to their race.`, 60, () => live.game.join(from))
  const shape = shaped(s, made); log(`page: screen ${screen.width}x${screen.height} x${devicePixelRatio}, picture ${shape ? shape.size.join('x') : '16:9'} at ${s.picture}, ${s.rate || 'no'} frames a second${s.rate ? '' : ' limit'}`)
  const game = live.game = await start({ net, online: signed, invited, files, addons: owned, sizes: list, times, came: (share) => { $('came').textContent = share < 1 ? ` ${Math.floor(share * 100)}% of the program is here.` : '' }, without: s.intros ? [] : INTROS, canvas: $('screen'), log, test, silent, ask, shown, context, settings: numbers(s, made), shape, volume: s.volume / 100, stopped: () => { box.hidden = false; if (test) console.log('DONE') } })
  const pad = live.input = input(game.press, log, s, () => two?.look()), far = session({ live, log })
  const two = made?.options?.coop ? adventure({ game, input: pad, wanted: () => load().coop, turns: () => load().turns, say: (text) => { log(`adventure: ${text}`); notice(text, 8); far.on()?.tell({ say: text }) } }) : null
  // a controller does not always count as somebody being there: the screen stays on while this page is in view
  const awake = () => { if (!document.hidden) navigator.wakeLock?.request('screen').then(() => log('page: the screen stays on')).catch((e) => log(`page: the screen may go off: ${e.message}`)) }
  awake(); document.addEventListener('visibilitychange', awake)
  box.hidden = true; const hide = setTimeout(() => { $('help').hidden = true }, 20000)
  new MutationObserver(() => game.blind(!!document.querySelector('dialog[open]:not(#ask)'))).observe(document.body, { subtree: true, attributeFilter: ['open'] })
  addEventListener('keydown', (e) => {
    if (['F9', 'F2'].includes(e.code) && !e.repeat) { e.preventDefault(); const d = $('options'); if (d.open) d.close(); else if (!document.querySelector('dialog[open]')) m.options(); return }
    if (typing(e) || e.repeat || e.ctrlKey || e.altKey || e.metaKey || Object.values(load().keys).includes(e.code)) return
    if (e.code === 'KeyF') fullscreen()
    if (e.code === 'KeyH') { clearTimeout(hide); help(); $('help').hidden = !$('help').hidden }
    if (e.code === 'KeyK') pad.apart()
    if (e.code === 'KeyJ' && accept) { const yes = accept; accept = null; $('notice').hidden = true; yes() }
    if (e.code === 'KeyL') box.hidden = !box.hidden
  })
  $('screen').addEventListener('dblclick', fullscreen)
  if (document.fullscreenElement) navigator.keyboard?.lock?.(['Escape']).catch(() => {})
  if (online) far.begin()
  for (const p of (q.get('press') ?? '').split(',').filter(Boolean)) { const [at, name] = p.split(':'); setTimeout(() => { log(`pressed ${name}`); pad.hold(BUTTONS[name], 200) }, at * 1000) }
  if (!test) return
  let n = 0, every = 0
  const shoot = async () => { const p = await game.picture(), c = new OffscreenCanvas(p.w, p.h), i = new ImageData(p.w, p.h); for (let y = 0; y < p.h; ++y) i.data.set(p.bytes.subarray(y * p.row, y * p.row + p.w * 4), y * p.w * 4); for (let k = 3; k < i.data.length; k += 4) i.data[k] = 255; c.getContext('2d').putImageData(i, 0, 0); await send(`frame${n++}.png`, await c.convertToBlob()) }
  // for a test driven from outside: go('cross right:900 _:500 cross') presses in turn (milliseconds), shoot() takes a picture
  Object.assign(window, { shoot, accept: () => accept?.(), memory: game.memory, pad, far, two, coop: game.coop, calls: () => [...new Int32Array(game.calls)].join(' '), lose: () => game.lose(), stop: () => game.stop('asked to stop'), apart: () => pad.apart(),
    go: async (keys, player = 0) => { for (const k of keys.split(' ')) { const [name, ms] = k.split(':'); if (name !== '_') pad.hold(name.split('+').reduce((b, x) => b | BUTTONS[x], 0), +ms || 120, player); await new Promise((r) => setTimeout(r, (+ms || 120) + 180)) } log(`keys done: ${keys.slice(0, 60)}`) } })
  if (q.get('every') !== '0') every = setInterval(() => shoot().catch((e) => log(`picture: ${e}`)), (+q.get('every') || 5) * 1000)
  setTimeout(() => { clearInterval(every); game.stop('time is up') }, +q.get('test') * 1000)
}
run().catch((e) => { box.hidden = false; log(`${e.stack ?? e}`); if (q.has('test')) console.log('DONE') })
