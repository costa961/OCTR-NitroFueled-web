// node server.mjs out port root...     serves the page, the built files (/out/) and the user's own game (/game/) to this PC only
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
const [out, port, ...roots] = process.argv.slice(2), here = import.meta.dirname
const TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' }
const inside = (root, name) => { const f = path.resolve(root, '.' + path.posix.normalize('/' + name)); return f.startsWith(path.resolve(root) + path.sep) ? f : null }
http.createServer((q, r) => {
  const url = decodeURIComponent(new URL(q.url, 'http://x').pathname)
  const head = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' }
  // only this PC's own page may ask: another site cannot name this host
  if (!/^(127\.0\.0\.1|localhost)(:|$)/.test(q.headers.host ?? '')) { r.writeHead(403); return r.end() }
  if (url === '/list') { // the game's files: path -> size, the first folder that has one wins
    const all = {}
    const walk = (root, at) => { for (const e of fs.readdirSync(path.join(root, at), { withFileTypes: true })) { const p = at ? at + '/' + e.name : e.name; if (e.isDirectory()) walk(root, p); else all[p] ??= fs.statSync(path.join(root, p)).size } }
    for (const root of roots) walk(root, '')
    r.writeHead(200, { ...head, 'Content-Type': 'application/json' }); return r.end(JSON.stringify(all))
  }
  if (q.method === 'POST' && url === '/save') { // a test's result (a picture, a log) into out/page
    const name = path.basename(new URL(q.url, 'http://x').searchParams.get('name') ?? ''); fs.mkdirSync(path.join(out, 'page'), { recursive: true })
    q.pipe(fs.createWriteStream(path.join(out, 'page', name || 'unnamed'))).on('finish', () => { r.writeHead(204, head); r.end() }); return
  }
  const file = url.startsWith('/game/') ? roots.map((x) => inside(x, url.slice(6))).find((f) => f && fs.existsSync(f)) : url.startsWith('/out/') ? inside(out, url.slice(5)) : inside(here, url === '/' ? 'index.html' : url.slice(1))
  let s
  try { s = fs.statSync(file); if (!s.isFile()) throw 0 } catch { r.writeHead(404, head); return r.end() }
  const m = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range ?? ''), a = m ? +m[1] : 0, b = m ? Math.min(+m[2], s.size - 1) : s.size - 1
  r.writeHead(m ? 206 : 200, { ...head, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': Math.max(0, b - a + 1), ...(m && { 'Content-Range': `bytes ${a}-${b}/${s.size}` }) })
  if (q.method === 'HEAD' || b < a) return r.end()
  fs.createReadStream(file, { start: a, end: b, highWaterMark: 1 << 20 }).pipe(r)
}).listen(+port, '127.0.0.1', () => console.log('ready'))
