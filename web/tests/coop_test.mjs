// node coop_test.mjs    the adventure for two: who drives while the game has one player
import assert from 'node:assert/strict'
const ticks = []; let now = 1000; globalThis.setInterval = (f) => ticks.push(f); globalThis.addEventListener = () => {}; globalThis.document = { querySelector: () => null }
Object.defineProperty(globalThis, 'performance', { value: { now: () => now } }); globalThis.HTMLInputElement = globalThis.HTMLSelectElement = class {}
const pad = (index) => ({ index, id: `pad ${index}`, connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) }), pads = [pad(0), pad(1)]
Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => pads } })
const { input, BUTTONS, bytes, nothing } = await import('../page/input.mjs'), { adventure } = await import('../page/coop.mjs')
const got = [], said = []; let runs = 1, wanted = true, turns = true, asked = null, two
const own = input((p, buttons, sticks, triggers, there) => { got[p] = { buttons, there } }, () => {}, {}, () => two.look())
const step = (ms = 4) => { now += ms; ticks[0]() }, hold = (p, b, is) => { pads[p].buttons[b].pressed = is }
step(); two = adventure({ game: { two: (there) => { asked = there; return runs } }, input: own, wanted: () => wanted, turns: () => turns, say: (t) => said.push(t) })
two.look(); assert.equal(asked, true); assert.match(said.at(-1), /Player 1 is at the wheel/)
hold(0, 0, true); hold(1, 1, true); step(); assert.equal(got[0].buttons, BUTTONS.cross); assert.equal(got[1].buttons, 0); assert.ok(got[1].there) // only the first one's buttons count
hold(1, 1, false); hold(1, 3, true); step(); step(300); assert.equal(own.wheel(), 0); step(300); assert.equal(own.wheel(), 1); assert.match(said.at(-1), /Player 2 is at the wheel/)
assert.equal(got[0].buttons, 0); step(); assert.equal(got[0].buttons, 0) // the triangle that took it is not for the game
hold(1, 3, false); step(); hold(1, 0, true); hold(0, 0, false); step(); assert.equal(got[0].buttons, BUTTONS.cross); assert.equal(got[1].buttons, 0)
hold(0, 3, true); step(); step(100); hold(0, 3, false); step(); hold(0, 3, true); step(450); assert.equal(own.wheel(), 1) // held, not tapped
hold(0, 3, false); runs = 2; two.look(); hold(0, 1, true); step(); assert.equal(got[0].buttons, BUTTONS.circle); assert.equal(got[1].buttons, BUTTONS.cross) // a race for two: each has their own
runs = 1; two.look(); pads[1].connected = false; step(); assert.equal(own.wheel(), 0); assert.equal(got[1].there, false); two.look(); assert.equal(asked, false); assert.equal(got[0].buttons, BUTTONS.circle)
const p = own.join('x', 'friend'); assert.equal(p, 1); step(); two.look(); own.state('x', bytes({ ...nothing(), buttons: BUTTONS.triangle })); step(); step(600); assert.equal(own.wheel(), 1) // a friend far away
own.state('x', null); step(); own.leave('x'); step(); assert.equal(own.wheel(), 0)
own.join('y', 'again'); step(); wanted = false; two.look(); assert.equal(asked, false); hold(0, 1, true); step(); assert.equal(got[0].buttons, BUTTONS.circle)
wanted = true; runs = 2; two.look(); step(); own.leave('y'); step(); two.look(); assert.equal(asked, false); assert.ok(got[1].there); assert.equal(got[1].buttons, 0); assert.match(said.at(-1), /Player 2 has left/) // gone in a race for two
runs = 1; two.look(); step(); assert.equal(got[1].there, false)
wanted = true; own.join('z', 'third'); step(); two.look(); own.state('z', bytes({ ...nothing(), buttons: BUTTONS.triangle })); step(); step(600); assert.equal(own.wheel(), 1)
turns = false; const lines = said.length; two.look(); step(); step(600); assert.equal(own.wheel(), 0); assert.equal(said.length, lines); assert.equal(got[1].buttons, 0); assert.equal(got[0].buttons, BUTTONS.circle) // no turns: player 1 drives
console.log('coop: all good')
