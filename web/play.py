#!/usr/bin/env python3
"""Opens the game in the browser: serves the page, what boot.py and web/shaders made, and your own game, to this PC only.

python web/play.py [folder with your game, its update and your add-ons]... [--port 8080] [--no-browser]
Without a folder, the page asks for it. web/build.py must have run once.
"""
import argparse, http.server, json, os, pathlib, posixpath, re, shutil, sys, urllib.parse, webbrowser

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'tools'))
import find_game

TYPES = {'.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json'}


def inside(root, name):
    file = (root / posixpath.normpath('/' + name).lstrip('/')).resolve()
    return file if file.is_relative_to(root) and file.is_file() else None


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    roots, addons, out = [], [], HERE / 'out'

    def log_message(self, *_):
        pass

    def handle(self):
        try:
            super().handle()
        except ConnectionError:  # the page was closed
            pass

    def head(self, code, size, kind='application/octet-stream', **more):
        self.send_response(code)
        for k, v in {'Content-Type': kind, 'Content-Length': size, 'Cross-Origin-Opener-Policy': 'same-origin',
                     'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store', **more}.items():
            self.send_header(k, str(v))
        self.end_headers()

    def do_GET(self):
        # only this PC's own page may ask: another site cannot name this host
        if not re.match(r'(127\.0\.0\.1|localhost)(:|$)', self.headers.get('Host', '')):
            return self.head(403, 0)
        url = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if url == '/list':
            files = {}
            for root in self.roots:
                for folder, _, names in os.walk(root):
                    for name in names:
                        file = pathlib.Path(folder, name)
                        files.setdefault(file.relative_to(root).as_posix(), file.stat().st_size)
            body = json.dumps(files).encode()
            self.head(200, len(body), TYPES['.json'])
            return self.wfile.write(body)
        if url == '/addons':
            body = json.dumps(self.addons).encode()
            self.head(200, len(body), TYPES['.json'])
            return self.wfile.write(body)
        if url.startswith('/game/'):
            file = next(filter(None, (inside(r, url[6:]) for r in self.roots)), None)
        elif url.startswith('/out/'):
            file = inside(self.out, url[5:])
        else:
            file = inside(HERE / 'page', 'index.html' if url == '/' else url)
        if not file:
            return self.head(404, 0)
        size, kind = file.stat().st_size, TYPES.get(file.suffix, 'application/octet-stream')
        part = re.fullmatch(r'bytes=(\d+)-(\d+)', self.headers.get('Range', ''))
        with open(file, 'rb') as f:
            if not part:
                self.head(200, size, kind)
                return shutil.copyfileobj(f, self.wfile, 1 << 20)
            first, last = int(part[1]), min(int(part[2]), size - 1)
            if first > last:
                return self.head(416, 0)
            f.seek(first)
            body = f.read(last - first + 1)
            self.head(206, len(body), kind, **{'Content-Range': f'bytes {first}-{last}/{size}'})
            self.wfile.write(body)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('folder', nargs='*')
    ap.add_argument('--port', type=int, default=8080)
    ap.add_argument('--no-browser', action='store_true')
    args = ap.parse_args()
    if not (Handler.out / 'boot/boot.wasm').is_file():
        sys.exit('first make it from your game: python web/build.py <folder with your game>')
    if args.folder:
        try:
            game = find_game.find(args.folder)
        except find_game.NotFound as e:
            sys.exit(str(e))
        find_game.describe(game)
        Handler.roots, Handler.addons = game['roots'], [label for label, _ in game['addons']]
    server = http.server.ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    url = f'http://127.0.0.1:{args.port}/'
    print(f'{url}  (Ctrl+C to stop)', flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
