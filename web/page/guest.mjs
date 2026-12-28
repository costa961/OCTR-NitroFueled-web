// A friend's page: no game here, only the host's picture and sound, and this computer's controller or keyboard.
import { join } from './stream.mjs'
import { devices, typing } from './input.mjs'
import { controls } from './controls.mjs'
import { load, save } from './settings.mjs'
const $ = (id) => document.getElementById(id), mine = devices(load()), dialog = controls(mine.change), name = $('name'), code = $('code'), video = $('far')
name.value = load().name; name.oninput = () => save({ name: name.value }); $('controls-open').onclick = dialog.open
const given = location.hash.slice(1); if (given) { code.value = given; $('code-row').hidden = true }
const show = () => { const g = navigator.getGamepads?.().find((g) => g?.connected); $('pads').textContent = g ? `Controller: ${g.id}` : 'No controller yet: connect one and press a button on it, or play with the keyboard.' }
show(); const looking = setInterval(show, 1000); let text = '', numbers = '', shown = 0
const say = (t) => { text = t; $('panel').textContent = `${text}\n${numbers}`.trim(); $('panel').hidden = false; clearTimeout(shown); shown = setTimeout(() => { $('panel').hidden = true }, 15000) }
$('join').onclick = async () => {
  $('join').disabled = true; $('problem').hidden = true
  try { const stream = await join({ code: code.value, name: name.value, video, mine, say, stats: (t) => { numbers = t; if (!$('panel').hidden) $('panel').textContent = `${text}\n${numbers}` } }); clearInterval(looking); $('start').hidden = true; video.hidden = false; addEventListener('pagehide', stream.close); video.onclick = () => { video.muted = false; video.play() } } catch (e) { $('problem').hidden = false; $('problem').textContent = e.message; $('join').disabled = false }
}
addEventListener('keydown', (e) => {
  if ($('start').hidden && e.code === 'F2') { e.preventDefault(); if (!document.querySelector('dialog[open]')) dialog.open(); say(text) }
  if (e.code === 'KeyF' && $('start').hidden && !typing(e) && !e.ctrlKey) document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().then(() => navigator.keyboard?.lock?.(['Escape'])).catch(() => {})
})
