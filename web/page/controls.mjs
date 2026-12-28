// The controls dialog, for the game's page and for a friend's: a key and a controller's button for each thing.
import { ACTIONS } from './input.mjs'
import { load, save } from './settings.mjs'
const BUTTON = ['A / ✕', 'B / ○', 'X / □', 'Y / △', 'LB / L1', 'RB / R1', 'LT / L2', 'RT / R2', 'Back / Share', 'Start / Options', 'Left stick', 'Right stick', 'D-pad up', 'D-pad down', 'D-pad left', 'D-pad right', 'Home', 'Touch pad']
const keyName = (c) => (c ? c.replace(/^Key|^Digit/, '').replace(/^Arrow(.*)/, '$1 arrow').replace(/^Numpad/, 'Num ') : '—')
const pressed = () => { const g = navigator.getGamepads().find((g) => g?.connected); return g ? g.buttons.flatMap((b, i) => (b.pressed || b.value > 0.5 ? [i] : [])) : [] }
/** open() shows it; changed(settings) is told of every change */
export function controls(changed = () => {}) {
  const d = document.createElement('dialog'); d.id = 'controls'
  d.innerHTML = `<h2>Controls</h2><div class="tabs"><button type="button" class="tab">Keyboard</button><button type="button" class="tab">Controller</button></div>
<div class="keytable"></div><p class="note"></p><div class="bar"><button type="button" class="other">Reset</button><button type="button">Done</button></div>`
  document.body.append(d)
  const [keys, pads] = d.querySelectorAll('.tab'), table = d.querySelector('.keytable'), note = d.querySelector('.note'), [reset, done] = d.querySelectorAll('.bar button')
  let pad = false, waiting = null, held = []
  const field = () => (pad ? 'pads' : 'keys'), mine = () => ACTIONS.filter((a) => (pad ? a[3] !== null : true)), now = (a) => load()[field()][a[0]] ?? a[pad ? 3 : 2]
  function draw() {
    keys.classList.toggle('active', !pad); pads.classList.toggle('active', pad)
    table.replaceChildren(...mine().flatMap((a) => {
      const label = document.createElement('span'), b = document.createElement('button'), is = waiting === a[0]
      label.textContent = a[1]; b.type = 'button'; b.className = is ? 'other waiting' : 'other'; b.textContent = is ? (pad ? 'press a button…' : 'press a key…') : pad ? BUTTON[now(a)] ?? `Button ${now(a)}` : keyName(now(a))
      b.onclick = () => { waiting = a[0]; held = pressed(); draw(); table.querySelector('.waiting')?.focus() }; return [label, b] }))
    const g = navigator.getGamepads().find((g) => g?.connected)
    note.textContent = pad ? (g ? `Controller: ${g.id}. Click an entry, then press the button for it.` : 'No controller found: connect one and press a button on it.') : 'Click an entry, then press the key for it. Enter always confirms and Backspace goes back, unless you use them here.'
  }
  /** what had it before gets the old one of what takes it */
  function give(to) {
    const all = { ...load()[field()] }, a = ACTIONS.find((x) => x[0] === waiting), old = now(a)
    for (const x of mine()) if (x !== a && now(x) === to) all[x[0]] = old
    all[a[0]] = to; waiting = null; changed(save({ [field()]: all })); draw()
  }
  d.addEventListener('keydown', (e) => { if (!waiting) return; e.preventDefault(); e.stopPropagation(); if (pad) { if (e.code === 'Escape') { waiting = null; draw() } } else if (!e.repeat) give(e.code) }, true)
  let timer = 0
  const poll = () => { if (!pad || !waiting) return; const on = pressed(); held = held.filter((i) => on.includes(i)); const b = on.find((i) => !held.includes(i)); if (b !== undefined) give(b) }
  keys.onclick = () => { pad = false; waiting = null; draw() }; pads.onclick = () => { pad = true; waiting = null; draw() }
  reset.onclick = () => { waiting = null; changed(save({ [field()]: {} })); draw() }; done.onclick = () => d.close()
  d.addEventListener('cancel', (e) => { if (waiting) e.preventDefault() }); d.onclose = () => { waiting = null; clearInterval(timer) }
  for (const e of ['gamepadconnected', 'gamepaddisconnected']) addEventListener(e, () => { if (d.open) draw() })
  return { open: () => { draw(); d.showModal(); timer = setInterval(poll, 30) } }
}
