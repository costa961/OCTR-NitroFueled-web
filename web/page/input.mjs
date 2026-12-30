// Keyboard and gamepads -> the console's pad.
export const BUTTONS = { l3: 2, r3: 4, options: 8, up: 0x10, right: 0x20, down: 0x40, left: 0x80, l2: 0x100, r2: 0x200, l1: 0x400, r1: 0x800, triangle: 0x1000, circle: 0x2000, cross: 0x4000, square: 0x8000, touchpad: 0x100000 }
/** what a key or a button can be: [name, what it does, its key, its button on the browser's standard gamepad]; the last four are the left stick */
export const ACTIONS = [
  ['cross', 'Accelerate / confirm (✕)', 'KeyX', 0], ['circle', 'Use item / back (○)', 'KeyC', 1], ['square', 'Brake (□)', 'KeyZ', 2], ['triangle', 'Triangle (△)', 'KeyV', 3],
  ['l1', 'Jump and drift (L1)', 'KeyQ', 4], ['r1', 'Jump and drift (R1)', 'KeyE', 5], ['l2', 'L2', 'Digit1', 6], ['r2', 'R2', 'Digit3', 7],
  ['left', 'Left', 'ArrowLeft', 14], ['right', 'Right', 'ArrowRight', 15], ['up', 'Up', 'ArrowUp', 12], ['down', 'Down', 'ArrowDown', 13],
  ['options', 'Pause (Options)', 'Escape', 9], ['touchpad', 'Touch pad', 'Tab', 8], ['l3', 'L3', '', 10], ['r3', 'R3', '', 11],
  ['stick-left', 'Stick left', 'KeyA', null], ['stick-right', 'Stick right', 'KeyD', null], ['stick-up', 'Stick up', 'KeyW', null], ['stick-down', 'Stick down', 'KeyS', null]]
const STICKS = { 'stick-left': [0, -1], 'stick-right': [0, 1], 'stick-up': [1, -1], 'stick-down': [1, 1] }
const ALSO = { Space: 'cross', Enter: 'cross', Backspace: 'circle' } // unless the player gave the key to something else
/** { key: name } and [name for each button], from what the player changed (settings.mjs, keys and pads) */
export const keysOf = (changed = {}) => { const all = { ...ALSO }; for (const [name, , key] of ACTIONS) { const k = changed[name] ?? key; if (k) all[k] = name } return all }
export const buttonsOf = (changed = {}) => { const all = []; for (const [name, , , button] of ACTIONS) if (button !== null) all[changed[name] ?? button] = name; all[17] ??= 'touchpad'; return all }
export const typing = (e) => e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || !!document.querySelector('dialog[open]')
/** full screen on or off; Esc stays a key of the game there (held down, it leaves) */
export const fullscreen = () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().then(() => navigator.keyboard?.lock?.(['Escape'])).catch(() => {}) }

/** the keyboard and the gamepads of this computer: keyboard() and pad(gamepad) add to a state {buttons, sticks, triggers} */
export function devices({ keys, pads } = {}) {
  let byKey = keysOf(keys), byButton = buttonsOf(pads); const down = new Set()
  addEventListener('focusin', (e) => { if (typing(e)) down.clear() })
  addEventListener('keydown', (e) => { if (!typing(e) && !e.ctrlKey && !e.metaKey && e.code in byKey) { down.add(e.code); e.preventDefault() } })
  addEventListener('keyup', (e) => down.delete(e.code)); addEventListener('blur', () => down.clear())
  return {
    change: (s) => { byKey = keysOf(s.keys); byButton = buttonsOf(s.pads); down.clear() },
    keyboard: (s) => { for (const k of down) { const name = byKey[k]; if (name in STICKS) s.sticks[STICKS[name][0]] += STICKS[name][1]; else s.buttons |= BUTTONS[name] } return s },
    pad: (g, s) => {
      g.buttons.forEach((b, i) => { const name = byButton[i]; if (b.pressed && name) s.buttons |= BUTTONS[name]; if (name === 'l2') s.triggers[0] = Math.max(s.triggers[0], b.value); if (name === 'r2') s.triggers[1] = Math.max(s.triggers[1], b.value) })
      for (let i = 0; i < 4; ++i) if (Math.abs(g.axes[i] ?? 0) > Math.abs(s.sticks[i])) s.sticks[i] = g.axes[i]
      return s
    } }
}
export const nothing = (buttons = 0) => ({ buttons, sticks: [0, 0, 0, 0], triggers: [0, 0] })
/** a state as the program reads it: [buttons, the four stick bytes, the two trigger bytes] */
export function bytes(s) {
  if (s.buttons & BUTTONS.l2) s.triggers[0] ||= 1; if (s.buttons & BUTTONS.r2) s.triggers[1] ||= 1
  return [s.buttons, s.sticks.map((v) => Math.round(127.5 + Math.max(-1, Math.min(1, v)) * 127.5)), s.triggers.map((v) => Math.round(v * 255))]
}

/** press(player, buttons, sticks, triggers, there); log(text); changed: settings.mjs. The first controller is player 1's, and so is the
 *  keyboard; the next ones are players 2 to 4, in the order they come, and so are the friends of an online session. apart() makes the
 *  keyboard a player of its own, or player 1's again. relay(on): one plays at a time, with player 1's controller in the game: who holds
 *  triangle for a moment takes the wheel, and passed(player) hears of it; relay(on, false): it is always player 1's. stay(on): to the game player 2 is still there when they go, or it would
 *  stop until they are back */
const TAKE = 500
export function input(press, log = () => {}, changed = {}, passed = () => {}) {
  const mine = devices(changed), held = [0, 0, 0, 0], places = [null, null, null, null], was = [true, false, false, false], far = new Map(), asking = [0, 0, 0, 0]; let own = false, last = 0, turns = false, take = true, stays = false, second = false, wheel = 0, calm = true
  const step = () => {
    last = performance.now(); const pads = navigator.getGamepads()
    for (let p = 0; p < 4; ++p) if (typeof places[p] === 'number' && !pads[places[p]]?.connected) places[p] = null
    if (!own) { const k = places.indexOf('keyboard'); if (k >= 0) places[k] = null }
    for (const g of pads) if (g?.connected && !places.includes(g.index)) { const p = places.indexOf(null); if (p >= 0) places[p] = g.index }
    if (own && !places.includes('keyboard')) { const p = places.indexOf(null, 1); if (p >= 0) places[p] = 'keyboard' }
    if (places[wheel] === null || !take) wheel = 0
    const all = []
    for (let p = 0; p < 4; ++p) {
      const s = nothing(held[p]), friend = far.get(places[p]), g = typeof places[p] === 'number' ? pads[places[p]] : null, there = p === 0 || places[p] !== null
      if (places[p] === 'keyboard' || (p === 0 && !places.includes('keyboard'))) mine.keyboard(s)
      if (g) mine.pad(g, s)
      if (there !== was[p]) { was[p] = there; log(`player ${p + 1} ${there ? `is here: ${friend?.name ?? g?.id ?? 'the keyboard'}` : 'left'}`) }
      all.push(friend ? [friend.state[0] | held[p], friend.state[1], friend.state[2], there] : [...bytes(s), there])
    }
    if (turns && take) all.forEach(([buttons], p) => { // the others' buttons do nothing else meanwhile
      if (p === wheel || !(buttons & BUTTONS.triangle)) asking[p] = 0; else if (!asking[p]) asking[p] = last; else if (last - asking[p] >= TAKE) { asking[p] = 0; wheel = p; calm = false; passed(p) } })
    if (!calm && (!take || !all[wheel][0])) calm = true // what took the wheel is not for the game
    all[1][3] = second = all[1][3] || (stays && second)
    all.forEach((s, p) => press(p, ...(turns && (p || !calm) ? bytes(nothing()) : turns ? all[wheel].slice(0, 3) : s.slice(0, 3)), s[3]))
  }
  setInterval(step, 4)
  return {
    hold: (b, ms, player = own ? Math.max(0, places.indexOf('keyboard')) : 0) => { held[player] |= b; setTimeout(() => { held[player] &= ~b }, ms) },
    relay: (is, may = true) => { turns = is; take = may }, stay: (is) => { stays = is }, wheel: () => wheel, there: (p) => was[p],
    apart: () => { own = !own }, change: mine.change,
    /** a friend far away: join(id, name) -> their player, 1 to 3, or -1 when there is no room; state as bytes() gives it; leave(id) */
    join: (id, name) => { const p = places.indexOf(null, 1); if (p < 0) return -1; const key = `far ${id}`; far.set(key, { name, state: bytes(nothing()) }); places[p] = key; return p },
    state: (id, state) => { const f = far.get(`far ${id}`); if (f) { f.state = state ?? bytes(nothing()); if (performance.now() - last > 6) step() } }, // the timer sleeps when the page is not in front
    leave: (id) => { const p = places.indexOf(`far ${id}`); if (p >= 0) places[p] = null; far.delete(`far ${id}`) } }
}
