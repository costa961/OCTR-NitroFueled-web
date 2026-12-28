// The first screen when the server has no game of its own: the user chooses their folder, the page looks for the game in
// it. The browser remembers the folder (where it can), and asks again for permission to read it.
import { find, walk } from './find.mjs'
const KEY = 'folder'
const store = (mode, use) => new Promise((done, fail) => {
  const o = indexedDB.open('ctr-web', 1); o.onupgradeneeded = () => o.result.createObjectStore('kept'); o.onerror = () => fail(o.error)
  o.onsuccess = () => { const t = o.result.transaction('kept', mode), r = use(t.objectStore('kept')); t.oncomplete = () => { o.result.close(); done(r.result) }; t.onerror = () => fail(t.error) }
})
/** made: what the program here was made from; -> { files, addons } once the user presses Play */
export async function choose(made) {
  const $ = (id) => document.getElementById(id), box = $('choose'), pick = $('pick'), play = $('play'), input = $('folder'), say = (t) => { $('found').textContent = t }
  box.hidden = false
  if (!made) { pick.disabled = true; say('The program is not here yet. It has to be made once from your game, on this computer:\npython web/build.py <folder with your game>'); return new Promise(() => {}) }
  let known = null; try { known = await store('readonly', (s) => s.get(KEY)) } catch { /* nothing remembered */ }
  return new Promise((done) => {
    let game = null
    const look = async (entries) => {
      game = null; play.hidden = true; pick.disabled = true; say('Looking for the game…')
      try {
        game = await find(entries, made)
        say(`${game.name}, version ${game.version}\n${game.addons.length ? 'Add-ons:\n' + game.addons.map((a) => '• ' + a.name).join('\n') : 'No add-ons'}`)
        play.textContent = 'Play'; play.hidden = false; pick.textContent = 'Another folder'; pick.className = 'other'; play.focus()
      } catch (e) { say(e.message) }
      pick.disabled = false
    }
    const go = () => { box.hidden = true; done({ files: game.files, addons: game.addons.map((a) => a.label) }) }
    if (known) { play.textContent = `Play from “${known.name}”`; play.hidden = false; pick.textContent = 'Another folder'; pick.className = 'other' }
    play.onclick = async () => {
      if (game) return go()
      try { if ((await known.requestPermission({ mode: 'read' })) !== 'granted') return say('The browser was not allowed to read the folder.') } catch (e) { return say(e.message) }
      await look(walk(known)); if (game) go()
    }
    pick.onclick = async () => {
      if (!window.showDirectoryPicker) return input.click()
      let folder; try { folder = await showDirectoryPicker({ id: 'game', mode: 'read' }) } catch (e) { if (e.name !== 'AbortError') input.click(); return }
      await look(walk(folder)); if (game) try { await store('readwrite', (s) => s.put(folder, KEY)) } catch { /* it will ask again */ }
    }
    input.onchange = () => { if (input.files.length) look([...input.files].map((f) => [f.webkitRelativePath, f])) }
  })
}
