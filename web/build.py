#!/usr/bin/env python3
"""Makes the web version from your own game: translates its shaders and its program into web/out (about five minutes).

python web/build.py <folder with your game, its update 1.21 and your add-ons>...
Needs: a decrypted dump of your own; Python packages capstone and ziglang. What it makes comes from your game: it is
for you, do not pass it on. Then: python web/play.py [the same folders]
"""
import argparse, importlib.util, pathlib, subprocess, sys, time

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'tools'))
import find_game, packages


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('folder', nargs='+')
    ap.add_argument('--out', default=HERE / 'out', type=pathlib.Path)
    ap.add_argument('--mods', type=pathlib.Path, help="a folder with your mods, in the native port's formats: packages (*.zip, *.pak, folders) and patches of the program (*.xml)")
    ap.add_argument('--with', dest='with_', action='append', default=[], choices=sorted(packages.EXTRAS), help='a package that comes with the port: cnk (Crash Nitro Kart Restored), loadouts (50 saved racers and karts)')
    ap.add_argument('--only-mods', action='store_true', help='the program is there already: only the files of the mods')
    args = ap.parse_args()
    missing = [m for m in ('capstone', 'ziglang') if not importlib.util.find_spec(m)]
    if missing:
        sys.exit(f'missing Python packages: python -m pip install {" ".join(missing)}')
    try:
        game = find_game.find(args.folder)
    except find_game.NotFound as e:
        sys.exit(str(e))
    find_game.describe(game)
    if game['version'] != '01.21':
        sys.exit('the web version needs the game with its update 1.21')
    try:
        mods = packages.prepare(game, args.mods, args.out, args.with_, lambda text: print(text, flush=True))
    except ValueError as e:
        sys.exit(f'mods: {e}')
    program, built = mods['program'] if mods else '', args.out.resolve() / 'boot/program_mods.txt'
    if args.only_mods:
        if program != (built.read_text() if built.is_file() else ''):
            sys.exit('these mods change the program, which must be made again: run this without --only-mods')
        return print('ready: python web/play.py')
    out, roots, start = args.out.resolve(), game['roots'], time.time()
    (out / 'boot').mkdir(parents=True, exist_ok=True)
    steps = (('the shaders', 'shaders/translate.py', out / 'shaders', *roots), ('the shaders, for WebGPU', 'shaders/wgsl.py', out / 'shaders'),
             ('the program', 'recomp/boot.py', '--build-only', '--out', out / 'boot', '--shaders', out / 'shaders', *(x for m in (args.mods, program and out / 'mods/program') if m for x in ('--mods', m.resolve())), *(x for r in roots for x in ('--root', r))))
    for what, script, *rest in steps:
        print(f'[{time.time() - start:4.0f}s] {what}', flush=True)
        if subprocess.run([sys.executable, str(HERE / script), *map(str, rest)]).returncode:
            sys.exit(f'{script} failed')
    built.write_text(program)
    print(f'[{time.time() - start:4.0f}s] ready: python web/play.py')


if __name__ == '__main__':
    main()
