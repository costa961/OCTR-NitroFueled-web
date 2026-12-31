// The online session's dialog and the panel over the picture: this browser hosts (stream.mjs).
import { host } from './stream.mjs'
import { load } from './settings.mjs'
const $ = (id) => document.getElementById(id)
/** live: { game, input }; -> begin() */
export function session({ live, log }) {
  let on = null
  const show = () => {
    $('session-new').hidden = !!on; $('session-on').hidden = !on; $('panel').hidden = !on
    if (on) { const f = on.friends(); $('friends').textContent = f.length ? f.join('\n') : 'Nobody is here yet.'; $('friends').style.whiteSpace = 'pre-line'; $('panel').textContent = f.length ? f.join('\n') : 'Streaming session: waiting for friends (F9: the link)' }
  }
  async function begin() {
    if (on || !live.game) return
    const s = load(), sound = await live.game.sounds; $('host').disabled = true
    try {
      const doors = await fetch('/guests').then((r) => (r.ok ? r.json() : null)).catch(() => null)
      if (!doors) throw new Error('The door for friends is closed. Start the server with it open: python web/play.py --online')
      on = await host({ name: s.name || 'Player 1', canvas: $('screen'), track: live.game.video, sound: sound ? sound.stream() : new MediaStream(), quality: s.quality, rate: s.rate || 60, pads: live.input, log, changed: show })
      $('link').value = doors.length ? `${doors[0]}/#${on.code}` : on.code
      $('link-note').textContent = `${/^https?:\/\/(127\.|localhost)/.test($('link').value) ? 'This link works on this computer only: web/docker/.env.example tells how to open it to your friends. ' : ''}Send this link to your friends${doors.length ? '' : ' (the code: they open this computer\'s address, on the friends\' port)'}. In the game choose Local Arcade and set Players to how many you are: each friend chooses a racer with their own controller. Keep this page in front: behind other windows or tabs it may slow down.`
      show(); if (!$('session').open) $('session').showModal()
    } catch (e) { log(`session: ${e.message}`); $('link-note').textContent = ''; alert(e.message) }
    $('host').disabled = false
  }
  $('host').addEventListener('click', begin); $('end').onclick = () => { on?.close(); on = null; show() }
  $('copy').onclick = async () => { $('link').select(); try { await navigator.clipboard.writeText($('link').value); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy' }, 1500) } catch { document.execCommand('copy') } }
  show(); return { begin, on: () => on }
}
