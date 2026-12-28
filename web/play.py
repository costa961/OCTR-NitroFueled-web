#!/usr/bin/env python3
"""Opens the game in the browser: serves the page, what build.py made and your own game, to this PC only.

python web/play.py [folder with your game, its update and your add-ons]... [--online] [--port 8080] [--no-browser]
Without a folder, the page asks for it. web/build.py must have run once.
--online opens a second door, for the friends you invite from the page: it has the page they join with and nothing of
the game. They need to reach it (the same network, or port 8081 forwarded, or web/docker for HTTPS).
"""
import argparse, functools, hashlib, http.server, json, os, pathlib, posixpath, re, shutil, socket, sys, threading, urllib.parse, webbrowser

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'tools'))
import find_game, sessions

TYPES = {'.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json'}
GUEST_FILES = {'/': 'guest.html', **{f'/{n}': n for n in ('guest.mjs', 'stream.mjs', 'input.mjs', 'controls.mjs', 'settings.mjs', 'style.css')}}
TYPES['.css'] = 'text/css'


def inside(root, name):
    file = (root / posixpath.normpath('/' + name).lstrip('/')).resolve()
    return file if file.is_relative_to(root) and file.is_file() else None


@functools.lru_cache
def edition():
    """A name for the page as it is now: another one after an update."""
    return hashlib.sha256(b''.join(f.read_bytes() for f in sorted((HERE / 'page').iterdir()) if f.is_file())).hexdigest()[:16]


@functools.lru_cache(maxsize=128)
def opened(roots, name):
    """A file of the game: (path, open file, its lock), or None. Kept open: finding and opening it again for each piece takes
    longer than reading the piece, where the folder is mounted in a container."""
    file = next(filter(None, (inside(r, name) for r in roots)), None)
    return file and (file, open(file, 'rb'), threading.Lock())


class Door(http.server.BaseHTTPRequestHandler):
    """What both doors do: the friends' page and the introductions."""
    protocol_version, owner, timeout = 'HTTP/1.1', False, 60
    sessions = sessions.Sessions(lambda text: print(text, flush=True))

    def log_message(self, *_):
        pass

    def handle(self):
        try:
            super().handle()
        except (ConnectionError, TimeoutError):  # the page was closed
            pass

    def head(self, code, size, kind='application/octet-stream', **more):
        self.send_response(code)
        for k, v in {'Content-Type': kind, 'Content-Length': size, 'Cross-Origin-Opener-Policy': 'same-origin',
                     'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                     'Referrer-Policy': 'no-referrer', **more}.items():
            self.send_header(k, str(v))
        self.end_headers()

    def json(self, value, code=200):
        body = json.dumps(value).encode()
        self.head(code, len(body), TYPES['.json'])
        self.wfile.write(body)

    def send_file(self, file, **more):
        if not file:
            return self.head(404, 0)
        info = file.stat()
        size, kind = info.st_size, TYPES.get(file.suffix, 'application/octet-stream')
        if self.command == 'HEAD':  # is the browser's copy still good? (page/kept.mjs)
            return self.head(200, size, kind, **{'X-Size': size, 'X-Version': f'{info.st_mtime_ns}-{size}'})
        part = re.fullmatch(r'bytes=(\d+)-(\d+)', self.headers.get('Range', ''))
        with open(file, 'rb') as f:
            if not part:
                self.head(200, size, kind, **more)
                return shutil.copyfileobj(f, self.wfile, 1 << 20)
            first, last = int(part[1]), min(int(part[2]), size - 1)
            if first > last:
                return self.head(416, 0)
            f.seek(first)
            body = f.read(last - first + 1)
            self.head(206, len(body), kind, **{'Content-Range': f'bytes {first}-{last}/{size}'})
            self.wfile.write(body)

    def send_piece(self, game):
        """The piece asked for of one of the game's files."""
        part = re.fullmatch(r'bytes=(\d+)-(\d+)', self.headers.get('Range', ''))
        if not game or not part:
            return self.send_file(game and game[0])
        file, f, lock = game
        with lock:
            size = f.seek(0, os.SEEK_END)
            first, last = int(part[1]), min(int(part[2]), size - 1)
            f.seek(min(first, size))
            body = f.read(max(0, last - first + 1))
        if not body:
            return self.head(416, 0)
        self.head(206, len(body), TYPES.get(file.suffix, 'application/octet-stream'), **{'Content-Range': f'bytes {first}-{first + len(body) - 1}/{size}'})
        self.wfile.write(body)

    def allowed(self):
        return True

    def do_GET(self):
        if not self.allowed():
            return self.head(403, 0)
        parts = urllib.parse.urlsplit(self.path)
        url = urllib.parse.unquote(parts.path)
        if url == '/stream/config':
            return self.json({'iceServers': sessions.ice_servers()})
        if url == '/stream/next':
            mail = self.sessions.next(urllib.parse.parse_qs(parts.query).get('key', [''])[0])
            return self.json(mail) if mail is not None else self.json([], 410)
        self.page(url)

    do_HEAD = do_GET

    def page(self, url):
        self.send_file(HERE / 'page' / GUEST_FILES[url] if url in GUEST_FILES else None)

    def do_POST(self):
        size = self.headers.get('Content-Length', '')
        if self.owner and self.tests and self.allowed() and self.path.startswith('/save?name='):  # a test's result
            file = self.out / 'page' / pathlib.PurePath(urllib.parse.unquote(self.path[11:])).name
            file.parent.mkdir(exist_ok=True)
            file.write_bytes(self.rfile.read(int(size)))
            return self.head(204, 0)
        origin = self.headers.get('Origin')
        # only pages from here: not another site's, in the same browser
        ours = origin is None or urllib.parse.urlsplit(origin).netloc == self.headers.get('Host')
        if not self.allowed() or not ours or not size.isdigit() or int(size) > sessions.BODY:
            self.close_connection = True
            return self.head(403, 0)
        try:
            body = json.loads(self.rfile.read(int(size)))
        except ValueError:
            body = None
        url = urllib.parse.urlsplit(self.path).path
        if not isinstance(body, dict) or not url.startswith('/stream/'):
            return self.head(400, 0)
        code, answer = self.sessions.post(url[8:], body, self.owner)
        self.json(answer, code)


class Handler(Door):
    """The owner's door: the game."""
    owner = True
    roots, addons, out, guests, tests, site = [], [], HERE / 'out', None, False, ''

    def allowed(self):
        # only this PC's own page may ask: another site cannot name this host. On a server (web/deploy), only its own name
        host = self.headers.get('Host', '')
        return bool(re.match(r'(127\.0\.0\.1|localhost)(:|$)', host)) or bool(self.site) and host.lower() == self.site

    def page(self, url):
        if url in ('/list', '/times'):  # /times: when each was changed, for a page that keeps what it reads; not here on this PC
            if url == '/times' and not self.site:
                return self.json(None)
            files, names = {}, set()
            for root in self.roots:
                for folder, _, found in os.walk(root):
                    for name in found:
                        file = pathlib.Path(folder, name)
                        path = file.relative_to(root).as_posix()
                        if path.lower() not in names:
                            names.add(path.lower())
                            info = file.stat()
                            files[path] = info.st_size if url == '/list' else int(info.st_mtime)
            return self.json(files)
        if url == '/addons':
            return self.json(self.addons)
        if url == '/guests':  # where friends come in
            return self.json(self.guests)
        if url.startswith('/game/'):
            return self.send_piece(opened(tuple(self.roots), url[6:]))
        if url.startswith('/out/'):
            return self.send_file(inside(self.out, url[5:]))
        if self.site and url == '/':
            # far from here each of the program's hundred threads would wait for its script: under an address of this
            # edition's the browser keeps them
            text = (HERE / 'page/index.html').read_text(encoding='utf-8').replace('<link', f'<base href="/v/{edition()}/"><link', 1).encode()
            self.head(200, len(text), TYPES['.html'])
            return self.wfile.write(text) if self.command != 'HEAD' else None
        old = {}
        if url.startswith('/v/'):
            _, _, name, url = url.split('/', 3) if url.count('/') > 2 else (*url.split('/', 2), '')
            if name == edition():
                old = {'Cache-Control': 'private, max-age=31536000, immutable'}
        self.send_file(inside(HERE / 'page', 'index.html' if url == '/' else url), **old)


def addresses():
    """This PC's address on its network, as far as it can tell without asking anyone."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(('192.0.2.1', 9))  # nothing is sent: it only picks the way out
            return [s.getsockname()[0]]
        except OSError:
            return []


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], OSError):
            super().handle_error(request, client_address)


def main():
    env = os.environ.get
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('folder', nargs='*')
    ap.add_argument('--port', type=int, default=8080)
    ap.add_argument('--host', default='127.0.0.1', help='only for a container, whose port is published to this PC only')
    ap.add_argument('--mods', action='append', default=[], help='a folder of files that stand in for the game\'s, laid out as the game is')
    ap.add_argument('--online', action='store_true', help='open the door for friends')
    ap.add_argument('--guests-port', type=int, default=8081)
    ap.add_argument('--guests-url', default=env('CTR_GUESTS_URL') or '', help='the address friends use, if not this PC\'s')
    ap.add_argument('--site', default=env('CTR_SITE') or '', help='the name of a private server of yours: only behind HTTPS and a login (web/deploy)')
    ap.add_argument('--out', type=pathlib.Path, default=HERE / 'out')
    ap.add_argument('--no-browser', action='store_true')
    ap.add_argument('--tests', action='store_true', help='keep in <out>/page what a page opened with ?test= sends')
    args = ap.parse_args()
    Handler.out, Handler.tests, Handler.site = args.out.resolve(), args.tests, args.site.lower()
    if not (Handler.out / 'boot/boot.wasm').is_file():
        sys.exit('first make it from your game: python web/build.py <folder with your game>')
    if args.folder:
        try:
            game = find_game.find(args.folder)
        except find_game.NotFound as e:
            sys.exit(str(e))
        find_game.describe(game)
        mods = [pathlib.Path(m).resolve() for m in args.mods]
        for m in mods:
            if not m.is_dir():
                sys.exit(f'{m} is not a folder')
        Handler.roots, Handler.addons = mods + game['roots'], [label for label, _ in game['addons']]
    elif args.mods:
        sys.exit('--mods needs the folder of your game too')
    if args.online:
        door = Server(('0.0.0.0', args.guests_port), Door)
        threading.Thread(target=door.serve_forever, daemon=True).start()
        Handler.guests = [args.guests_url.rstrip('/')] if args.guests_url else [f'http://{a}:{args.guests_port}' for a in addresses()]
        print('friends come in at', ' or '.join(Handler.guests) or f'port {args.guests_port}')
    server = Server((args.host, args.port), Handler)
    url = env('CTR_URL') or f'http://127.0.0.1:{args.port}/'  # a container's port has another number outside
    print(f'{url}  (Ctrl+C to stop)', flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
