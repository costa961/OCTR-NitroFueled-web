// Keyboard and gamepads -> the console's pad.
export const BUTTONS = { l3: 2, r3: 4, options: 8, up: 0x10, right: 0x20, down: 0x40, left: 0x80, l2: 0x100, r2: 0x200, l1: 0x400, r1: 0x800, triangle: 0x1000, circle: 0x2000, cross: 0x4000, square: 0x8000, touchpad: 0x100000 }
const B = BUTTONS
// the browser's standard gamepad, button by button
const STANDARD = [B.cross, B.circle, B.square, B.triangle, B.l1, B.r1, B.l2, B.r2, B.touchpad, B.options, B.l3, B.r3, B.up, B.down, B.left, B.right, 0, B.touchpad]
const KEYS = { ArrowUp: B.up, ArrowDown: B.down, ArrowLeft: B.left, ArrowRight: B.right, KeyX: B.cross, Space: B.cross, Enter: B.cross, KeyC: B.circle, Backspace: B.circle, KeyZ: B.square, KeyV: B.triangle, KeyQ: B.l1, KeyE: B.r1, Digit1: B.l2, Digit3: B.r2, Escape: B.options, Tab: B.touchpad }
const STICK = { KeyA: [0, -1], KeyD: [0, 1], KeyW: [1, -1], KeyS: [1, 1] }
/** press(player, buttons, sticks, triggers, there); log(text). The first controller is player 1's, and so is the keyboard; the next ones are players 2 to 4,
 *  in the order they come. apart() makes the keyboard a player of its own, or player 1's again */
export function input(press, log = () => {}) {
  const down = new Set(), held = [0, 0, 0, 0], places = [null, null, null, null], was = [true, false, false, false]; let own = false
  addEventListener('keydown', (e) => { if (e.code in KEYS || e.code in STICK) { down.add(e.code); e.preventDefault() } })
  addEventListener('keyup', (e) => down.delete(e.code)); addEventListener('blur', () => down.clear())
  const step = () => {
    const pads = navigator.getGamepads()
    for (let p = 0; p < 4; ++p) if (places[p] !== null && places[p] !== 'keyboard' && !pads[places[p]]?.connected) places[p] = null
    if (!own) { const k = places.indexOf('keyboard'); if (k >= 0) places[k] = null }
    for (const g of pads) if (g?.connected && !places.includes(g.index)) { const p = places.indexOf(null); if (p >= 0) places[p] = g.index }
    if (own && !places.includes('keyboard')) { const p = places.indexOf(null, 1); if (p >= 0) places[p] = 'keyboard' }
    for (let p = 0; p < 4; ++p) {
      let buttons = held[p]; const sticks = [0, 0, 0, 0], triggers = [0, 0], g = pads[places[p]], there = p === 0 || places[p] !== null
      if (places[p] === 'keyboard' || (p === 0 && !places.includes('keyboard'))) for (const k of down) { buttons |= KEYS[k] ?? 0; if (STICK[k]) sticks[STICK[k][0]] += STICK[k][1] }
      if (g) {
        g.buttons.forEach((b, i) => { if (b.pressed) buttons |= STANDARD[i] ?? 0 })
        for (let i = 0; i < 4; ++i) if (Math.abs(g.axes[i] ?? 0) > Math.abs(sticks[i])) sticks[i] = g.axes[i]
        triggers[0] = g.buttons[6]?.value ?? 0; triggers[1] = g.buttons[7]?.value ?? 0
      }
      if (buttons & B.l2) triggers[0] ||= 1; if (buttons & B.r2) triggers[1] ||= 1
      if (there !== was[p]) { was[p] = there; log(`player ${p + 1} ${there ? `is here: ${g?.id ?? 'the keyboard'}` : 'left'}`) }
      press(p, buttons, sticks.map((v) => Math.round(127.5 + Math.max(-1, Math.min(1, v)) * 127.5)), triggers.map((v) => Math.round(v * 255)), there)
    }
  }
  setInterval(step, 4)
  return { hold: (b, ms, player = own ? Math.max(0, places.indexOf('keyboard')) : 0) => { held[player] |= b; setTimeout(() => { held[player] &= ~b }, ms) }, apart: () => { own = !own } }
}
