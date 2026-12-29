#!/usr/bin/env python3
"""Opens the game in the browser: serves the page, what build.py made and your own game, to this PC only.

python web/play.py [folder with your game, its update and your add-ons]... [--online] [--port 8080] [--no-browser]
Without a folder, the page asks for it. web/build.py must have run once.
--online opens a second door, for the friends you invite from the page: it has the page they join with and nothing of
the game. They need to reach it (the same network, or port 8081 forwarded, or web/docker for HTTPS).
"""
import argparse, bisect, functools, hashlib, http.server, json, os, pathlib, posixpath, re, shutil, socket, struct, sys, threading, urllib.parse, webbrowser

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'tools'))
import find_game, online, sessions

TYPES = {'.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json'}
GUEST_FILES = {'/': 'guest.html', **{f'/{n}': n for n in ('guest.mjs', 'stream.mjs', 'input.mjs', 'controls.mjs', 'settings.mjs', 'style.css')}}
TYPES['.css'] = 'text/css'


def inside(root, name):
    file = (root / posixpath.normpath('/' + name).lstrip('/')).resolve()
    return file if file.is_relative_to(root) and file.is_file() else None


class Patched:
    """An archive of the game as the mods have it: the user's own file with the changed pieces over it and after its end
    (scripts/archive_patch.py: "BBPAK001"). Neither file is written."""
    def __init__(self, file, patch):
        self.file, self.patch, self.at, self.pieces = open(file, 'rb'), open(patch, 'rb'), 0, []
        magic, self.own, n = struct.unpack('<8sQI', self.patch.read(20))
        self.patch.seek(n, os.SEEK_CUR)
        if magic != b'BBPAK001' or self.own != self.file.seek(0, os.SEEK_END):
            raise ValueError(f'{file}: the mods were made ready for another copy of the game')
        for _ in range(*struct.unpack('<I', self.patch.read(4))):
            at, size = struct.unpack('<QI', self.patch.read(12))
            self.pieces.append((at, size, self.patch.tell()))
            self.patch.seek(size, os.SEEK_CUR)
        self.pieces.sort()
        self.starts, self.longest = [p[0] for p in self.pieces], max((p[1] for p in self.pieces), default=0)
        self.size = max([self.own] + [at + size for at, size, _ in self.pieces])

    def seek(self, to, whence=os.SEEK_SET):
        self.at = to + (self.size if whence == os.SEEK_END else 0)
        return self.at

    def read(self, n):
        start, end = self.at, min(self.at + n, self.size)
        out = bytearray(max(0, end - start))
        if start < self.own:
            self.file.seek(start)
            own = self.file.read(min(end, self.own) - start)
            out[:len(own)] = own
        for at, size, where in self.pieces[bisect.bisect_left(self.starts, start - self.longest):bisect.bisect_left(self.starts, end)]:
            a, b = max(at, start), min(at + size, end)
            if a < b:
                self.patch.seek(where + a - at)
                out[a - start:b - start] = self.patch.read(b - a)
        self.at = max(start, end)
        return bytes(out)

    def close(self):
        self.file.close(), self.patch.close()


class Mods:
    """What web/tools/packages.py made ready: files in place of the game's, and changes in its archives."""
    def __init__(self, out):
        self.folder, about = out / 'mods', {}
        if (self.folder / 'mods.json').is_file():
            about = json.loads((self.folder / 'mods.json').read_text(encoding='utf-8'))
        self.files, self.patched = ({k.lower(): (k, self.folder / v) for k, v in about.get(part, {}).items()} for part in ('files', 'patched'))
        self.names, self.online, self.program = [f"{m['name']} {m['version']}" for m in about.get('mods', [])], about.get('online', True), about.get('program', '')

    def over(self, file, name):
        """The changes a file of the game has, or None."""
        return self.patched[name.lower()][1] if name.lower() in self.patched else None

    def size(self, file, name):
        patch = self.over(file, name)
        if not patch:
            return file.stat().st_size
        whole = Patched(file, patch)
        whole.close()
        return whole.size


@functools.lru_cache
def edition():
    """A name for the page as it is now: another one after an update."""
    return hashlib.sha256(b''.join(f.read_bytes() for f in sorted((HERE / 'page').iterdir()) if f.is_file())).hexdigest()[:16]


@functools.lru_cache(maxsize=128)
def opened(roots, name, mods=None):
    """A file of the game: (path, open file, its lock), or None. Kept open: finding and opening it again for each piece takes
    longer than reading the piece, where the folder is mounted in a container."""
    if mods and name.lower() in mods.files:
        file = mods.files[name.lower()][1]
        return file, open(file, 'rb'), threading.Lock()
    file = next(filter(None, (inside(r, name) for r in roots)), None)
    patch = file and mods and mods.over(file, name)
    return file and (file, Patched(file, patch) if patch else open(file, 'rb'), threading.Lock())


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
        if game and not part and isinstance(game[1], Patched):
            return self.head(416, 0)  # in pieces only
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
    roots, addons, out, guests, tests, site, players = [], [], HERE / 'out', None, False, '', None
    mods = None

    def allowed(self):
        # only this PC's own page may ask: another site cannot name this host. On a server (web/deploy), only its own name
        host = self.headers.get('Host', '')
        return bool(re.match(r'(127\.0\.0\.1|localhost)(:|$)', host)) or bool(self.site) and host.lower() == self.site

    def page(self, url):
        if url in ('/list', '/times'):  # /times: when each was changed, for a page that keeps what it reads; not here on this PC
            if url == '/times' and not self.site:
                return self.json(None)
            files, names = {}, set()
            for name, file in self.mods.files.values() if self.mods else ():
                names.add(name.lower())
                files[name] = file.stat().st_size if url == '/list' else int(file.stat().st_mtime)
            for root in self.roots:
                for folder, _, found in os.walk(root):
                    for name in found:
                        file = pathlib.Path(folder, name)
                        path = file.relative_to(root).as_posix()
                        if path.lower() not in names:
                            names.add(path.lower())
                            patch = self.mods and self.mods.over(file, path)
                            files[path] = self.mods.size(file, path) if patch and url == '/list' else file.stat().st_size if url == '/list' else int(max(f.stat().st_mtime for f in (file, patch or file)))
            return self.json(files)
        if url == '/addons':
            return self.json(self.addons)
        if url == '/mods':
            return self.json({'names': self.mods.names, 'online': self.mods.online} if self.mods and self.mods.names else None)
        if url == '/guests':  # where friends come in
            return self.json(self.guests)
        if url == '/online':  # the game's own online mode, when there is a server for it
            return self.json(self.players and self.players.about())
        if url == '/online/ws':
            ours = urllib.parse.urlsplit(self.headers.get('Origin', '')).netloc == self.headers.get('Host')  # no other site's page
            if not self.players or not ours or self.headers.get('Upgrade', '').lower() != 'websocket':
                return self.head(403, 0)
            return self.players.serve(self)
        if url.startswith('/game/'):
            return self.send_piece(opened(tuple(self.roots), url[6:], self.mods))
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
    ap.add_argument('--game-server', default=env('CTR_GAME_SERVER') or '', help="the server of the game's own online mode (web/online)")
    ap.add_argument('--game-server-key', type=pathlib.Path, default=env('CTR_GAME_SERVER_KEY') or 'ctr_ps4.pub', help='the public half of the key it signs with')
    ap.add_argument('--names', default=env('CTR_NAMES') or None, help='a file where the names of its players are kept')
    ap.add_argument('--out', type=pathlib.Path, default=HERE / 'out')
    ap.add_argument('--no-browser', action='store_true')
    ap.add_argument('--tests', action='store_true', help='keep in <out>/page what a page opened with ?test= sends')
    args = ap.parse_args()
    Handler.out, Handler.tests, Handler.site = args.out.resolve(), args.tests, args.site.lower()
    if not (Handler.out / 'boot/boot.wasm').is_file():
        sys.exit('first make it from your game: python web/build.py <folder with your game>')
    mods, built = Mods(Handler.out), Handler.out / 'boot/program_mods.txt'
    if mods.program != (built.read_text() if built.is_file() else ''):
        sys.exit('the mods change the program, which must be made again: python web/build.py <folder with your game> --mods <folder with your mods>')
    if mods.names and not args.folder:
        sys.exit('with mods, give the folder of your game here: python web/play.py <folder>')
    if args.folder:
        try:
            game = find_game.find(args.folder)
        except find_game.NotFound as e:
            sys.exit(str(e))
        find_game.describe(game)
        own = [pathlib.Path(m).resolve() for m in args.mods]
        for m in own:
            if not m.is_dir():
                sys.exit(f'{m} is not a folder')
        Handler.mods = mods if mods.names else None
        for name in mods.names:
            print(f'  mod: {name}')
        Handler.roots, Handler.addons = own + game['roots'], [label for label, _ in game['addons']]
    elif args.mods:
        sys.exit('--mods needs the folder of your game too')
    if args.game_server:
        Handler.players = online.Online(args.game_server, args.game_server_key, args.names, lambda text: print(text, flush=True))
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
