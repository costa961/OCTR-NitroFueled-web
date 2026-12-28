"""The container's start: makes the web version from the game in /game when that has not been done yet, or was done from
another copy of the game or by another version of this program; then serves it."""
import hashlib, os, pathlib, subprocess, sys

WEB, GAME, MADE = pathlib.Path(__file__).resolve().parents[1], '/game', pathlib.Path('/made')
sys.path.insert(0, str(WEB / 'tools'))
import find_game

# what the made files depend on, besides the game
SOURCES = [*sorted((WEB / 'recomp').rglob('*')), *sorted((WEB / 'shaders').glob('*')), WEB / 'build.py',
           *sorted((WEB.parent / 'third_party/gcn2hlsl').rglob('*')), *sorted((WEB.parent / 'patches').glob('*'))]


def main():
    try:
        game = find_game.find([GAME])
    except find_game.NotFound as e:
        sys.exit(f'{e}\nSet CTR_GAME, in web/docker/.env, to the folder that holds your decrypted dump: the base game, its update 1.21 and your add-ons.')
    mods = pathlib.Path('/mods')
    xml = sorted(mods.glob('*.xml')) if mods.is_dir() else []
    mark = hashlib.sha256()
    for file in [f for f in SOURCES if f.is_file()] + [game['roots'][0] / 'eboot.bin'] + xml:
        mark.update(file.name.encode() + hashlib.sha256(file.read_bytes()).digest())
    done = MADE / 'made'
    if not done.is_file() or done.read_text() != mark.hexdigest():
        print('Making the web version from your game: this happens once and takes some minutes.')
        done.unlink(missing_ok=True)
        if subprocess.run([sys.executable, str(WEB / 'build.py'), GAME, '--out', str(MADE), *(['--mods', str(mods)] if xml else [])]).returncode:
            sys.exit(1)
        done.write_text(mark.hexdigest())
    files = ['--mods', '/mods/files'] if (mods / 'files').is_dir() else []
    os.execv(sys.executable, [sys.executable, str(WEB / 'play.py'), GAME, '--out', str(MADE), '--host', '0.0.0.0', '--port', '8080',
                              '--online', '--no-browser', *files])


if __name__ == '__main__':
    main()
