// What the player chose, remembered by this browser, and the numbers the program reads before it starts
// (web/recomp/boot_services.h, settings[]; web/recomp/options.py says what each does).
const KEY = 'ctr-settings'
const DEFAULTS = { language: 'auto', rate: 60, counter: false, full: false, intros: false, volume: 100, picture: '1080', blur: true, unlock: false, event: 0, shape: 'auto', keys: {}, pads: {}, name: '', net: false, nick: '', quality: '720', coop: false, turns: true, own: true }
export function load() { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return { ...DEFAULTS } } }
export function save(changes) { const all = { ...load(), ...changes }; try { localStorage.setItem(KEY, JSON.stringify(all)) } catch { /* not kept */ } return all }

/** the console's number of each language, by the browser's name for it */
const NUMBERS = { en: 1, fr: 2, es: 3, de: 4, it: 5, 'pt-BR': 17, 'es-419': 20, ar: 21 }
const NAMES = { en: 'English', fr: 'Français', es: 'Español', de: 'Deutsch', it: 'Italiano', 'pt-BR': 'Português (Brasil)', 'es-419': 'Español (Latinoamérica)', ar: 'العربية' }
/** what each edition of the game speaks -> [code, name] */
export const languages = (title) => (title === 'CUSA13795' ? ['en', 'es-419', 'fr', 'pt-BR'] : ['en', 'fr', 'de', 'it', 'es', 'ar']).map((c) => [c, NAMES[c]])
/** the chosen language, or the first of the browser's that this edition speaks */
export function language(chosen, title) {
  const codes = languages(title).map(([c]) => c); if (codes.includes(chosen)) return chosen
  for (const l of navigator.languages ?? []) { const c = codes.find((c) => c === l) ?? codes.find((c) => c.split('-')[0] === l.split('-')[0]); if (c) return c }
  return 'en'
}
const bits = (f) => new Uint32Array(new Float32Array([f]).buffer)[0]
/** the logos' videos before the start screen, which the program can do without */
export const INTROS = ['archives/octane_intro_logo_atvi.bk2', 'archives/openinglogo.bk2']
/** size of the picture -> which change of the program draws it, 1 a smaller scene, 2 a larger one, and how much larger */
export const PICTURES = { 720: [1, 2 / 3], 900: [1, 5 / 6], 1080: null, 1440: [2, 4 / 3], 1620: [2, 1.5] }
const WIDE = 16 / 9, eight = (n) => Math.round(n / 8) * 8
/** shapes of the picture; auto: the screen's own, as the browser tells it */
export const SHAPES = { auto: 0, '5:4': 5 / 4, '4:3': 4 / 3, '3:2': 3 / 2, '16:10': 16 / 10, '16:9': WIDE, '21:9': 64 / 27, '32:9': 32 / 9 }
/** the picture when it is not 16:9, or null -> { size: [width, height], view: [x, y] }: the game draws its 16:9 picture view[0] times as wide
 *  and view[1] times as high, and more of the track around it */
export function shaped(s, made, { width, height } = globalThis.screen ?? { width: 16, height: 9 }, dots = globalThis.devicePixelRatio ?? 1) {
  if (!made?.options?.picture?.includes(3)) return null
  if (s.each && made.options.coop) { // two players, each with a whole 16:9 picture of their own: one twice as wide, of which each sees a half (halves.mjs)
    const area = 1920 * 1080 * (PICTURES[s.picture]?.[1] ?? 1) ** 2, w = eight(Math.sqrt(area / 2 * WIDE)), h = eight(w / WIDE); return { size: [2 * w, h], shown: [w, h], view: [0.5, 1] } }
  const ratio = Math.min(32 / 9, Math.max(5 / 4, SHAPES[s.shape] || width / height)); if (Math.abs(ratio / WIDE - 1) < 0.02) return null
  const area = 1920 * 1080 * (PICTURES[s.picture]?.[1] ?? 1) ** 2, own = [width * dots, height * dots].map(Math.round)
  // as many points as the 16:9 picture has, or exactly the screen's when they are nearly as many
  const exact = Math.abs(own[0] / own[1] / ratio - 1) < 0.01 && Math.abs(own[0] * own[1] / area - 1) < 0.2 && own.every((n) => n % 8 === 0)
  return { size: exact ? own : [eight(Math.sqrt(area * ratio)), eight(Math.sqrt(area / ratio))], view: [Math.min(1, WIDE / ratio), Math.min(1, ratio / WIDE)] }
}
/** settings, what the program was made from (made_from.json) -> settings[] */
export function numbers(s, made) {
  const n = new Uint32Array(16), can = made?.options ?? {}, picture = can.picture ? PICTURES[s.picture] : null
  n[0] = NUMBERS[language(s.language, made?.title)]; n[1] = { 30: 2, 0: 0 }[s.rate] ?? 1
  n[2] = can.blur && !s.blur ? 1 : 0; n[3] = can.unlock && s.unlock ? 1 : 0; n[4] = can.event?.includes(+s.event) ? +s.event : 0
  if (picture) { n[5] = picture[0]; n[6] = bits(picture[1]); n[9] = 1 }
  const shape = shaped(s, made) // the scene keeps the size asked for, and the screen has its own
  if (shape) { n[5] = 3; n[6] = bits(PICTURES[s.picture]?.[1] ?? 1); n[7] = shape.size[0]; n[8] = shape.size[1]; n[9] = 1; n.set([...shape.view, 1, 1].map(bits), 12) }
  return n
}
