#!/usr/bin/env python3
"""Sends the game in the browser to a private server of yours, over SSH: the images, what was made from your game, and your game.

python web/deploy/ship.py user@server <folder with your game> [--dir /srv/ctr] [--made web/out] [--only image,made,game] [--dry-run]

Run web/build.py first. Only what the server lacks is sent, so a stopped run goes on where it was. No registry in between:
everything goes from this computer straight to yours. Nothing is started or deleted there, and .env is made by hand there.
"""
import argparse, io, os, pathlib, shlex, subprocess, sys, tarfile, tempfile, time

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'tools'))
import find_game

IMAGES = {'ctr-server:local': (HERE / 'Dockerfile', HERE.parents[1]), 'ctr-online:local': (HERE.parent / 'online/Dockerfile', HERE.parent / 'online')}  # name: (made by, from)
CONFIG = ('compose.yml', 'compose.shared.yml', 'Caddyfile', 'caddy-entry.sh', 'caddy-site.example', '.env.example')
MADE = ('boot/boot.wasm', 'boot/image.bin', 'boot/made_from.json', 'shaders/shaders.pack')
MORE = ('shaders/pipelines.json', 'boot/program_mods.txt', 'mods/mods.json')  # not always there
PLATFORMS = {'x86_64': 'linux/amd64', 'aarch64': 'linux/arm64', 'arm64': 'linux/arm64'}


def game_files(game):
    """{path on the server: file}: the update, what it leaves of the base game, and the add-ons."""
    files, seen = {}, set()
    for name, root in zip(('update', 'base') if len(game['roots']) > 1 else ('base',), game['roots']):
        for folder, _, found in os.walk(root):
            for file in (pathlib.Path(folder, f) for f in found):
                path = file.relative_to(root).as_posix()
                if path.lower() not in seen or path.lower() in ('eboot.bin', 'sce_sys/param.sfo'):  # by these the server knows the game
                    files[f'game/{name}/{path}'] = file
                    seen.add(path.lower())
    for source in game['sources']:
        source = pathlib.Path(source)
        if source.is_file():
            files[f'game/addons/{source.name}'] = source
        else:  # a folder: the server only asks what add-on it is
            files[f'game/addons/{source.name}/sce_sys/param.sfo'] = source / 'sce_sys/param.sfo'
    return files


class Server:
    def __init__(self, ssh, host, folder):
        self.ssh, self.host, self.folder = shlex.split(ssh, posix=os.name != 'nt'), host, folder

    def start(self, command, **more):
        return subprocess.Popen([*self.ssh, self.host, command], **more)

    def ask(self, command):
        r = subprocess.run([*self.ssh, self.host, command], stdout=subprocess.PIPE)
        if r.returncode:
            sys.exit(f'{self.host} did not do: {command}')
        return r.stdout.decode()

    def has(self):
        """{path: (size, time)} of what is there."""
        out = self.ask(f'mkdir -p {self.at()}/game {self.at()}/made {self.at()}/mods && cd {self.at()} && find game made -type f -exec stat -c "%s %Y %n" {{}} +')
        return {name: (int(size), int(when)) for size, when, name in (line.split(' ', 2) for line in out.splitlines())}

    def at(self):
        return shlex.quote(self.folder)

    def send(self, files):
        """files: {path there: file here}, as one stream: a file that was cut is shorter there, and goes again next time."""
        total, began = sum(f.stat().st_size for f in files.values()), time.time()
        cut = None
        far = self.start(f'umask 022 && tar -C {self.at()} -xpf -', stdin=subprocess.PIPE)
        try:
            with tarfile.open(fileobj=far.stdin, mode='w|', bufsize=1 << 20, format=tarfile.PAX_FORMAT) as tar:
                for path, file in files.items():
                    info = tarfile.TarInfo(path)
                    info.size, info.mtime, info.mode = file.stat().st_size, int(file.stat().st_mtime), 0o644
                    with open(file, 'rb') as f:
                        tar.addfile(info, Counted(f, self.teller(total, began)))
                    self.done += info.size
            far.stdin.close()
        except OSError as e:  # Windows says a cut connection as "invalid argument"
            cut = e
            try:
                far.stdin.close()
            except OSError:
                pass
            if far.wait() == 0:
                raise
        if far.wait() or cut:
            sys.exit('\nthe connection was cut: run it again to go on')
        print()

    done, told = 0, 0

    def teller(self, total, began):
        def tell(n):
            now = time.time()
            if now - self.told > 1:
                self.told = now
                at = self.done + n
                rate = at / max(.1, now - began)
                print(f'\r  {at / 1e9:.2f} of {total / 1e9:.2f} GB, {rate / 1e6:.1f} MB/s, {(total - at) / rate / 60:.0f} minutes left   ', end='', flush=True)
        return tell


class Counted(io.RawIOBase):
    def __init__(self, f, tell):
        self.f, self.tell, self.n = f, tell, 0

    def read(self, size=-1):
        data = self.f.read(size)
        self.n += len(data)
        self.tell(self.n)
        return data


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('server', help='user@server, as ssh takes it')
    ap.add_argument('folder', nargs='+', help='the folder with your game, its update and your add-ons')
    ap.add_argument('--dir', default='/srv/ctr')
    ap.add_argument('--made', type=pathlib.Path, default=HERE.parent / 'out')
    ap.add_argument('--only', default='image,made,game')
    ap.add_argument('--ssh', default='ssh', help='the ssh command, with its options (-p 2222 ...)')
    ap.add_argument('--dry-run', action='store_true', help='only say what would be sent')
    args = ap.parse_args()
    only = set(args.only.split(','))
    if only - {'image', 'made', 'game'}:
        ap.error('--only takes image, made, game')
    try:
        game = find_game.find(args.folder)
    except find_game.NotFound as e:
        sys.exit(str(e))
    find_game.describe(game)
    missing = [m for m in MADE if not (args.made / m).is_file()]
    if missing:
        sys.exit(f'{args.made} lacks {", ".join(missing)}: run web/build.py first')
    want = {}
    if 'made' in only:
        want.update({f'made/{m}': args.made / m for m in (*MADE, *MORE) if (args.made / m).is_file()})
        for part in ('files', 'patched'):  # the mods, ready to be served (web/tools/packages.py)
            want.update({f'made/{p.relative_to(args.made).as_posix()}': p for p in sorted((args.made / 'mods' / part).rglob('*')) if p.is_file()})
    if 'game' in only:
        want.update(game_files(game))
    server = Server(args.ssh, args.server, args.dir)
    if args.dry_run:
        return print(f'{len(want)} files, {sum(f.stat().st_size for f in want.values()) / 1e9:.1f} GB, to {args.dir} on {args.server}')
    has = server.has()
    lack = {p: f for p, f in want.items() if has.get(p) != (f.stat().st_size, int(f.stat().st_mtime))}
    need = sum(f.stat().st_size for f in lack.values())
    free = int(server.ask(f'df -Pk {server.at()} | tail -n 1').split()[3]) * 1024
    if need > free - (1 << 30):
        sys.exit(f'the server has {free / 1e9:.1f} GB free, and {need / 1e9:.1f} GB (and one to spare) are needed')
    if 'image' in only:
        kind = server.ask('uname -m').strip()
        if kind not in PLATFORMS:
            sys.exit(f'the server is a {kind}: only x86-64 and 64-bit ARM ones are supported')
        print(f'the images, for {PLATFORMS[kind]}')
        for name, (file, root) in IMAGES.items():
            if subprocess.run(['docker', 'build', '--platform', PLATFORMS[kind], '-f', str(file), '-t', name, str(root)]).returncode:
                sys.exit(f'the image {name} could not be made')
        save = subprocess.Popen(['docker', 'save', '--platform', PLATFORMS[kind], *IMAGES], stdout=subprocess.PIPE)
        load = server.start('docker load', stdin=save.stdout)
        save.stdout.close()
        if load.wait() or save.wait():
            sys.exit('the images did not reach the server (does this user run docker there?)')
    with tempfile.TemporaryDirectory() as plain:  # git may have given them Windows' line ends
        for name in CONFIG:
            pathlib.Path(plain, name).write_bytes((HERE / name).read_bytes().replace(b'\r\n', b'\n'))
        server.send({name: pathlib.Path(plain, name) for name in CONFIG})
    server.done = 0
    if want:
        print(f'{len(want) - len(lack)} files are there already, {len(lack)} to send, {need / 1e9:.1f} GB')
    if lack:
        server.send(lack)
    old = sorted(p for p in has if p.split('/')[0] in only and p not in want)
    if old:
        print(f'{len(old)} files there are of no use any more (nothing deletes them): {", ".join(old[:5])}{"..." if len(old) > 5 else ""}')
    print(f'Everything is there. On the server, in {args.dir}: the first time cp .env.example .env and fill it in; then docker compose up -d')


if __name__ == '__main__':
    main()
