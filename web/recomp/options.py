"""What the page lets the player choose before the game starts: changes to the program that are translated beside the
original and picked while it runs, by a number the page writes (boot.c, settings[]). The changes themselves are the
native port's (scripts/patches.py, patches/*.xml), found by their signatures."""
import json, pathlib, struct, sys

REPO = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'scripts'))
import patches

# settings[]: 0 language, 1 refreshes for each frame, then the fields below; 9 the console is a PS4 Pro
FIELDS = {'blur': 2, 'unlock': 3, 'event': 4, 'picture': 5, 'heap': 10}
# numbers the page gives rather than chooses, where they stand in the changed code -> their place in settings[]
NUMBERS = {0x5CA1AB1E: 6, 0x5CA1AB2E: 7, 0x5CA1AB3E: 8}


def changes(elf, title):
    """{field: {value: [(offset, bytes)]}}: what this copy of the game has the places for."""
    bundled = {patches.selection_key(key): meta for key, _, meta in patches.external_patches(REPO / 'patches', title_id=title)}
    scaled = lambda res: (patches.render_patches({'render_res': res})[0][2], struct.pack('<f', patches.RENDER_SCALES[res]), 0x5CA1AB1E)
    wide = patches.render_patches({'ultrawide': '1', 'ultrawide_size': '1280x720'})[0][2]
    number = lambda n: struct.pack('<I', n)
    wanted = {('blur', 1): (bundled.get(patches.GAME_PATCH_KEYS['patch_no_motion_blur']), ()),
              ('unlock', 1): (bundled.get(patches.GAME_PATCH_KEYS['patch_unlock_all']), ()),
              ('event', 1): (patches.theme_patches({'theme': 'halloween'})[0][2], ()),
              ('event', 2): (patches.theme_patches({'theme': 'golden'})[0][2], ())}
    for value, res in ((1, '720'), (2, '1620')):  # smaller than the screen's 1920x1080; larger, drawn on a doubled screen
        meta, old, new = scaled(res)
        wanted['picture', value] = meta, ((old, number(new)),)
    wanted['picture', 3] = wide, ((number(1280), number(0x5CA1AB2E)), (number(720), number(0x5CA1AB3E)))
    out = {}
    for (field, value), (meta, swaps) in wanted.items():
        if meta is None:
            continue
        lines = []
        for line in meta.iter('Line'):
            try:
                offset = patches.locate(line, int(line.get('Address'), 0) - patches.EBOOT_BASE, elf)
            except ValueError as e:
                print(f'options: {field} {value}: {e}')
                break
            data = patches.encode(line)
            for old, new in swaps:
                data = data.replace(old, new)
            lines.append((offset, data))
        else:
            out.setdefault(field, {})[value] = lines
    return {f: v for f, v in out.items() if f != 'picture' or len(v) == 3}


def mods(folder, elf, title):
    """The changes in the user's own patch files (folder/*.xml, the port's format): [(offset, bytes)], always on."""
    found = patches.external_patches(folder, title_id=title) if folder else []
    return patches.compile_external(found, patches.eboot_segments(elf), elf)


def save(out, title, folder=None):
    elf = (out / 'eboot.elf').read_bytes()
    text = lambda lines: [(o, d.hex()) for o, d in lines]
    found = changes(elf, title)
    (out / 'options.json').write_text(json.dumps({'fields': {f: {str(k): text(v) for k, v in x.items()} for f, x in found.items()},
                                                 'mods': text(mods(folder, elf, title))}))


def load(out):
    file = pathlib.Path(out) / 'options.json'
    data = json.loads(file.read_text()) if file.is_file() else {'fields': {}, 'mods': []}
    lines = lambda v: [(o, bytes.fromhex(d)) for o, d in v]
    return {f: {int(k): lines(v) for k, v in x.items()} for f, x in data['fields'].items()}, lines(data['mods'])
