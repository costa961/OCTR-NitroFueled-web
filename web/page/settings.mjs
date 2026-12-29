// What the player chose, remembered by this browser, and the numbers the program reads before it starts
// (web/recomp/boot_services.h, settings[]; web/recomp/options.py says what each does).
const KEY = 'ctr-settings'
const DEFAULTS = { language: 'auto', rate: 60, counter: false, full: false, intros: false, volume: 100, picture: '1080', blur: true, unlock: false, event: 0, keys: {}, pads: {}, name: '', net: false, nick: '', quality: '720' }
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
/** size of the picture -> which change of the program draws it: 1 a smaller scene, 2 a larger one, 3 another shape */
export const PICTURES = { 720: [1, 2 / 3], 900: [1, 5 / 6], 1080: null, 1440: [2, 4 / 3], 1620: [2, 1.5] }
/** settings, what the program was made from (made_from.json) -> settings[] */
export function numbers(s, made) {
  const n = new Uint32Array(16), can = made?.options ?? {}, picture = can.picture ? PICTURES[s.picture] : null
  n[0] = NUMBERS[language(s.language, made?.title)]; n[1] = s.rate === 30 ? 2 : 1
  n[2] = can.blur && !s.blur ? 1 : 0; n[3] = can.unlock && s.unlock ? 1 : 0; n[4] = can.event?.includes(+s.event) ? +s.event : 0
  if (picture) { n[5] = picture[0]; n[6] = bits(picture[1]); n[9] = 1 }
  return n
}
