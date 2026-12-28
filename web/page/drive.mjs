// node drive.mjs browser.exe url seconds [picture.png every]    opens url in a browser of its own and prints its console;
// FOLDER=path: chosen in the page's #folder, then #play is pressed;
// LOGIN=url: opened first, with its name and password (https://name:password@host/);
// COMMANDS=file: lines added to it are run in the page as they come
// ends when the page logs a line that starts with "DONE", or when the time is up
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const [browser, url, seconds, picture, every] = process.argv.slice(2)
const kept = process.env.PROFILE, profile = kept || fs.mkdtempSync(path.join(os.tmpdir(), 'ctr-web-')), port = 9400 + (process.pid % 500)
const child = spawn(browser, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--enable-unsafe-webgpu', '--mute-audio', ...(process.env.CHROME_ARGS ?? '').split(' ').filter(Boolean), '--window-size=1280,720', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' })
const end = async (code) => { if (kept) await Promise.race([close?.(), new Promise((r) => setTimeout(r, 3000))]); child.kill(); setTimeout(() => { if (!kept) try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) } catch { /* the browser still holds it */ } process.exit(code) }, 700) }
let target, close
for (let k = 0; k < 100 && !target; ++k) { await new Promise((r) => setTimeout(r, 100)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page') } catch { /* not up yet */ } }
if (!target) { console.log('the browser did not start'); end(2) } else {
  const ws = new WebSocket(target.webSocketDebuggerUrl); let id = 0; const waiting = new Map()
  const send = (method, params = {}, sessionId) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params, sessionId })) })
  const shot = async () => { const { data } = await send('Page.captureScreenshot'); if (data) fs.writeFileSync(picture, Buffer.from(data, 'base64')) }
  ws.onmessage = async ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) { waiting.get(m.id)?.(m.result ?? {}); waiting.delete(m.id); return }
    if (m.method === 'Runtime.consoleAPICalled') { const line = m.params.args.map((a) => a.value ?? a.description).join(' '); console.log(line); if (line.startsWith('DONE')) { if (picture) await shot(); end(0) } }
    if (m.method === 'Runtime.exceptionThrown') console.log('EXCEPTION', m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    if (m.method === 'Inspector.targetCrashed') { console.log('the page crashed'); end(5) }
  }
  await new Promise((r) => { ws.onopen = r })
  close = () => send('Browser.close')
  await send('Runtime.enable'); await send('Inspector.enable'); await send('Page.enable'); if (process.env.LOGIN) { await send('Page.navigate', { url: process.env.LOGIN }); await new Promise((r) => setTimeout(r, 2500)) } await send('Page.navigate', { url })
  if (process.env.FOLDER) {
    const node = async (selector) => { for (;;) { const { root } = await send('DOM.getDocument'), r = root && await send('DOM.querySelector', { nodeId: root.nodeId, selector }); if (r?.nodeId) return r.nodeId; await new Promise((r) => setTimeout(r, 200)) } }
    await node('#pick:not([hidden])'); await send('DOM.setFileInputFiles', { files: [process.env.FOLDER], nodeId: await node('#folder') })
    await node('#play:not([hidden])'); if (picture) await shot(); await send('Runtime.evaluate', { expression: "document.getElementById('play').click()", userGesture: true })
  }
  if (process.env.COMMANDS) { let done = 0; fs.writeFileSync(process.env.COMMANDS, ''); setInterval(() => { const l = fs.readFileSync(process.env.COMMANDS, 'utf8').split('\n').slice(0, -1); for (; done < l.length; ++done) send('Runtime.evaluate', { expression: l[done] }) }, 100) }
  if (picture && every) setInterval(shot, every * 1000)
  setTimeout(async () => { console.log('-- time is up'); if (picture) await shot(); end(0) }, seconds * 1000)
}
