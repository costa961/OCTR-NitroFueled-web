// The user's own game, when the server has none: they choose its folder and the page looks for the game in it. The browser
// remembers the folder (where it can), and asks again for permission to read it.
import { find, walk } from './find.mjs'
const KEY = 'folder', $ = (id) => document.getElementById(id)
const store = (mode, use) => new Promise((done, fail) => {
  const o = indexedDB.open('ctr-web', 1); o.onupgradeneeded = () => o.result.createObjectStore('kept'); o.onerror = () => fail(o.error)
  o.onsuccess = () => { const t = o.result.transaction('kept', mode), r = use(t.objectStore('kept')); t.oncomplete = () => { o.result.close(); done(r.result) }; t.onerror = () => fail(t.error) }
})
/** made: what the program here was made from; ready(is it, name of a remembered folder). -> get(): { files, addons }, or null when the user has yet to choose */
export async function choose(made, ready) {
  const pick = $('pick'), input = $('folder'), say = (t) => { $('found').textContent = t }; let game = null, known = null
  try { known = await store('readonly', (s) => s.get(KEY)) } catch { /* nothing remembered */ }
  const again = () => { pick.textContent = 'Another folder' }
  async function look(entries) {
    game = null; ready(false); pick.disabled = true; say('Looking for the game…')
    try { game = await find(entries, made); say(`${game.name}, version ${game.version}\n${game.addons.length ? `Add-ons: ${game.addons.map((a) => a.name).join(', ')}` : 'No add-ons'}`); again(); ready(true) } catch (e) { say(e.message) }
    pick.disabled = false
  }
  pick.hidden = false; ready(!!known, known?.name)
  if (known) { say(`Your game: the folder “${known.name}”`); again() } else say('Your decrypted dump: the base game, its update 1.21 and, if you have them, your add-ons, in any folders inside the one you choose. Your files are only read, by this page, on this computer.')
  pick.onclick = async () => {
    if (!window.showDirectoryPicker) return input.click()
    let folder; try { folder = await showDirectoryPicker({ id: 'game', mode: 'read' }) } catch (e) { if (e.name !== 'AbortError') input.click(); return }
    await look(walk(folder)); if (game) try { await store('readwrite', (s) => s.put(folder, KEY)) } catch { /* it will ask again */ }
  }
  input.onchange = () => { if (input.files.length) look([...input.files].map((f) => [f.webkitRelativePath, f])) }
  return async () => {
    if (!game && known) { try { if ((await known.requestPermission({ mode: 'read' })) !== 'granted') { say('The browser was not allowed to read the folder.'); return null } } catch (e) { say(e.message); return null } await look(walk(known)) }
    return game && { files: game.files, addons: game.addons.map((a) => a.label) }
  }
}
