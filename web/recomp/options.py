"""What the page lets the player choose before the game starts: changes to the program that are translated beside the
original and picked while it runs, by a number the page writes (boot.c, settings[]). The changes themselves are the
native port's (scripts/patches.py, patches/*.xml), found by their signatures."""
import json, pathlib, struct, sys
import xml.etree.ElementTree as ET

REPO = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'scripts'))
import patches

# settings[]: 0 language, 1 refreshes for each frame (0: as many frames as come), then the fields below; 9 the console is a PS4 Pro
PACKAGES = 'OCTR-Mod-Content.xml'
FIELDS = {'blur': 2, 'unlock': 3, 'event': 4, 'picture': 5, 'heap': 10}
# numbers the page gives rather than chooses, where they stand in the changed code -> their place in settings[]
NUMBERS = {0x5CA1AB1E: 6, 0x5CA1AB2E: 7, 0x5CA1AB3E: 8}
# a place outside the program that the changed code reads, as if in its image -> where in settings[] it is
PLACES = {0x0CA1AB10: 12}


# What a picture that is not 16:9 needs beyond changed bytes: C that runs after an instruction (shape.h). The game's cameras keep
# their height and take the screen's shape by themselves: a wider one shows more at the sides, a narrower one would lose them, and
# is made to look wider; what is placed over a racer is moved to where the page draws the panels (page/shaders.mjs).
# (the instruction and what follows it, ?? any byte; its size; the C)
AFTER = [('c4 c1 7a 10 85 d0 00 00 00 c5 fa 59 05 ?? ?? ?? ?? c5 fa 11 95 f0 fe ff ff c5 fa 11 43 3c', 0, 'v0[0]=wider(v0[0]);'),
         ('c5 fa 10 83 d0 00 00 00 c5 fa 11 85 40 ff ff ff e8 ?? ?? ?? ?? c5 fa 10 93 cc 02 00 00 c5 fa 10 9b 14 01 00 00', 0, 'v0[0]=wider(v0[0]);'),
         ('c5 fa 10 45 a0 c5 f8 28 4d 90 c5 f8 28 55 80 48 8d 7d a8 e8 ?? ?? ?? ?? 49 8b 46 40 c5 fb 10 45 a8', 19,
          'over_racer(rbp+(uint64_t)INT64_C(-88),rbx);')]


def after(elf):
    """{offset: C}, as long as each has its one place in this copy of the game"""
    out = {}
    for signature, at, text in AFTER:
        line = ET.Element('Line', Type='bytes', Address=hex(patches.EBOOT_BASE), Value=signature[3 * at:3 * at + 2], Signature=signature, SignatureOffset=hex(at))
        out[patches.locate(line, 0, elf)] = text
    return out


def camera(elf):
    """[(offset, bytes)]: the projection of the cameras of what stands on the panels (the fruit beside its number), where it is copied
    for drawing, times the four numbers at settings[12], as the page does with the panels. The place is the one of the port's 16:10
    (scripts/aspect_ratio_data, by tcosi)."""
    line = next(ET.parse(REPO / 'scripts/aspect_ratio_data/16x10.xml').getroot().iter('Line'))
    at, old = patches.locate(line, int(line.get('Address'), 0) - patches.EBOOT_BASE, elf), patches.encode(line)
    new, place = old[:old.index(bytes.fromhex('0f1083b0000000'))], next(iter(PLACES))
    for column in range(4):
        new += b'\x0f\x10\x83' + struct.pack('<I', 0xb0 + 16 * column)                       # movups xmm0, [rbx + column]
        new += b'\x0f\x59\x05' + struct.pack('<i', place - (at + len(new) + 7))              # mulps xmm0, [rip + place]
        new += b'\x0f\x11\x81' + struct.pack('<I', 0x90 + 16 * column)                       # movups [rcx + column], xmm0
    return [(at, new + b'\x90' * (len(old) - len(new)))]


def changes(elf, title):
    """{field: {value: [(offset, bytes)]}}: what this copy of the game has the places for."""
    bundled = {patches.selection_key(key): meta for key, _, meta in patches.external_patches(REPO / 'patches', title_id=title)}
    scaled = lambda res: (patches.render_patches({'render_res': res})[0][2], struct.pack('<f', patches.RENDER_SCALES[res]), 0x5CA1AB1E)
    wide = patches.render_patches({'ultrawide': '1', 'ultrawide_size': '1280x720'})[0][2]
    inside = patches.render_patches({'render_res': '1080', 'layout_internal': '720'})[0][2]  # the scene's own size, apart from the screen's
    number = lambda n: struct.pack('<I', n)
    wanted = {('blur', 1): (bundled.get(patches.GAME_PATCH_KEYS['patch_no_motion_blur']), ()),
              ('unlock', 1): (bundled.get(patches.GAME_PATCH_KEYS['patch_unlock_all']), ()),
              ('event', 1): (patches.theme_patches({'theme': 'halloween'})[0][2], ()),
              ('event', 2): (patches.theme_patches({'theme': 'golden'})[0][2], ())}
    for value, res in ((1, '720'), (2, '1620')):  # smaller than the screen's 1920x1080; larger, drawn on a doubled screen
        meta, old, new = scaled(res)
        wanted['picture', value] = meta, ((old, number(new)),)
    shape = ET.Element('Metadata')
    shape.extend([*wide.iter('Line'), *inside.iter('Line')])
    wanted['picture', 3] = shape, ((number(1280), number(0x5CA1AB2E)), (number(720), number(0x5CA1AB3E)), (scaled('720')[1], number(0x5CA1AB1E)))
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
    if 3 in out.get('picture', {}):
        try:
            places = after(elf)
            out['picture'][3] += camera(elf) + [(at, b'') for at in places]
        except ValueError as e:
            print(f'options: picture 3: {e}')
            del out['picture'][3]
    return {f: v for f, v in out.items() if f != 'picture' or {1, 2} <= set(v)}


def mods(folders, elf, title):
    """The changes in the user's own patch files (*.xml, the port's format) and in their mod packages (tools/packages.py),
    which must all find their place, as in the port: [(offset, bytes)], always on."""
    found = [p for f in folders for p in patches.external_patches(f, title_id=title)]
    packages = [p for p in found if p[1].name == PACKAGES]
    segments = patches.eboot_segments(elf)
    try:
        lines = patches.compile_external(packages, segments, elf, strict=True, require_verification=True)
        own = patches.compile_external([p for p in found if p not in packages], segments, elf)
        for at, data in own:
            if any(at < o + len(d) and o < at + len(data) for o, d in lines):
                raise ValueError(f'one of your patches (*.xml) and a mod package change the same place, {at + patches.EBOOT_BASE:#x}')
    except ValueError as e:
        sys.exit(str(e))
    return lines + own


def after_of(folder):
    file = pathlib.Path(folder) / 'options.json'
    return {int(k): v for k, v in json.loads(file.read_text()).get('after', {}).items()} if file.is_file() else {}


def save(out, title, folders=()):
    elf = (out / 'eboot.elf').read_bytes()
    text = lambda lines: [(o, d.hex()) for o, d in lines]
    found, always = changes(elf, title), mods(folders, elf, title)
    for field, values in list(found.items()):  # a choice of the menu that a mod leaves no place for
        if any(o < at + len(new) and at < o + len(d) for lines in values.values() for o, d in lines for at, new in always):
            print(f'options: {field}: a mod changes the same code: it is not in the menu')
            del found[field]
    (out / 'options.json').write_text(json.dumps({'fields': {f: {str(k): text(v) for k, v in x.items()} for f, x in found.items()},
                                                 'after': after(elf) if 3 in found.get('picture', {}) else {}, 'mods': text(always)}))


def load(out):
    file = pathlib.Path(out) / 'options.json'
    data = json.loads(file.read_text()) if file.is_file() else {'fields': {}, 'mods': []}
    lines = lambda v: [(o, bytes.fromhex(d)) for o, d in v]
    return {f: {int(k): lines(v) for k, v in x.items()} for f, x in data['fields'].items()}, lines(data['mods'])
