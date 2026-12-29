"""The native port's mod packages (mod.json, or plain .pak files) made ready for the browser: which there are, that they go
together and with this copy of the game, and what they change. The rules and the work are the port's own (scripts/mod_*.py,
docs/mod-packaging.html); the game's files are only read.

prepare() leaves in <out>/mods:
    mods.json    {"mods": [{id, name, version, author}], "online": false when one of them is for playing alone,
                  "program": a digest of the changes to the program ("" without any),
                  "files": {file of the game: file here}, "patched": {archive of the game: its changes, here}}
    files/       files that stand in for the game's, or that it does not have
    patched/     what changes inside its archives (scripts/archive_patch.py), which web/play.py puts over them as it serves
    program/     what changes in its program, for web/build.py to translate
"""
import hashlib, json, os, pathlib, shutil, sys, xml.etree.ElementTree as ET

REPO = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'scripts'))
import mod_content, mod_format, mod_library, mod_options, mod_overlays, mod_variants, racer_registry, tacho_cnk  # noqa: E402
from mod_components import long_path, sha, under  # noqa: E402

PROGRAM = 'OCTR-Mod-Content.xml'
EXTRAS = {'cnk': tacho_cnk.CNK, 'loadouts': tacho_cnk.LOADOUTS}  # packages that come with the port
# what the packages may ask of the port's settings: here the picture is always this one
SETTINGS = {'output_res': '1920x1080', 'render_res': '1080', 'widescreen_layout': 'off'}


def sources(folder, extras, title, state):
    """The packages: *.zip, *.pak and folders of the user's, then those that come with the port."""
    found = []
    if folder:
        for p in sorted(pathlib.Path(folder).iterdir(), key=lambda p: p.name.casefold()):
            if p.suffix.lower() in ('.zip', '.pak') if p.is_file() else p.name != 'files' and any(p.iterdir()):
                found.append(p)
    for name in extras:
        found.append(tacho_cnk.eu_package(EXTRAS[name], state / 'eu') if title == tacho_cnk.EU else EXTRAS[name])
    return found


def link(source, target):
    """target is source under another name: not a copy, where the disk allows it."""
    target.parent.mkdir(parents=True, exist_ok=True)
    for way in (os.symlink, os.link, shutil.copy2):
        try:
            return way(source, target)
        except (OSError, NotImplementedError) as e:
            error = e
    raise error


def view(roots, folder):
    """The game's archives in one folder, as the port's scripts expect them: names of the user's own files, never written."""
    shutil.rmtree(folder, ignore_errors=True)
    for root in roots:
        for p in sorted((root / 'archives').glob('*.pak')):
            if not os.path.lexists(folder / 'archives' / p.name):
                link(p, folder / 'archives' / p.name)
    return folder


def original(roots, name):
    """The game's own file of that name, whatever its case, or None."""
    for root in roots:
        at = root
        for part in name.split('/'):
            at = next((p for p in at.iterdir() if p.name.lower() == part.lower()), None) if at.is_dir() else None
            if at is None:
                break
        if at is not None:
            return at


def replacement(op, folder, roots):
    """A game_file operation's file, after the checks the port does."""
    old, name = original(roots, op['target']), op['target']
    if op.get('original_sha256') is None:
        if old:
            raise ValueError(f'{name} was to be a new file, and the game has it')
    elif not old or sha(old) != op['original_sha256']:
        raise ValueError(f'{name} is not the one the mod was made for')
    new = under(folder, op['payload'])
    if sha(new) != op['patched_sha256']:
        raise ValueError(f'{name}: the replacement is damaged')
    return new


def keep_times(new, old):
    """A file made again with the same contents is the same file: browsers that keep it need not ask for it again."""
    for p in new.rglob('*'):
        was = old / p.relative_to(new)
        if p.is_file() and was.is_file() and p.stat().st_size == was.stat().st_size and sha(p) == sha(was):
            os.utime(p, ns=(was.stat().st_atime_ns, was.stat().st_mtime_ns))


def prepare(game, folder, out, extras=(), say=print):
    """game: find_game.find()'s; folder: where the user's packages are, or None; -> mods.json's contents, or None without mods.
    ValueError when they cannot be used, saying why."""
    out = pathlib.Path(out).resolve()
    state, ready, roots, title = out / 'mods-state', out / 'mods', game['roots'], game['title']
    given = sources(folder, extras, title, state)
    if not given:  # said in the file too: a server that had some learns it (web/deploy/ship.py)
        shutil.rmtree(ready, ignore_errors=True)
        ready.mkdir(parents=True)
        (ready / 'mods.json').write_text('{"mods": []}', encoding='utf-8')
        return None
    if game['version'] != '01.21':
        raise ValueError('mod packages need the game with its update 1.21')
    library = state / 'library'
    catalog = mod_library.scan(library, state / 'catalog', given)
    if catalog['messages']:
        raise ValueError('\n'.join(catalog['messages']))
    chosen = json.loads(p.read_text(encoding='utf-8')) if folder and (p := pathlib.Path(folder) / 'options.json').is_file() else {}
    nobody = state / 'none.json'  # the port's list of what is off: here every package in the folder is on
    names = mod_content.selected(library, nobody)
    folders = {n: mod_library.folder(library, n) for n in names}
    base, _ = mod_variants.choose([mod_content.metadata(f) for f in folders.values()], SETTINGS)
    problems = mod_content.conflicts(library, nobody, base, chosen)
    if problems:
        raise ValueError('these mods do not go together:\n' + '\n'.join(problems))

    making = out / 'mods-new'
    shutil.rmtree(making, ignore_errors=True)
    (making / 'files').mkdir(parents=True)
    patch = ET.Element('Patch')
    ET.SubElement(ET.SubElement(patch, 'TitleID'), 'ID').text = title
    files, entries, added, mods, online = {}, [], [], [], True
    for name in names:
        at, m = folders[name], mod_content.metadata(folders[name])
        whole = {}
        if 'schemaVersion' in m:
            _, m = mod_format.resolve(m, base, mod_options.effective(m, chosen.get(name)))
            whole = {r['file']: under(at, r['file']) for r in m['files'] if r['file'].startswith('archives/')}
            for op in m.get('operations', []):
                if op['kind'] == 'game_file':
                    whole[op['target']] = replacement(op, at, roots)
                elif op['kind'].startswith('shader_'):
                    raise ValueError(f'{name} changes shaders of the native port, which are not used here')
                else:
                    entries.append((op, at))
            for key, values in m.get('constraints', {}).items():
                if (base | m.get('settings', {})).get(key) not in values:
                    raise ValueError(f'{name} needs the port\'s setting {key} to be {" or ".join(values)}, which is not so here')
            ignored = sorted({**m.get('settings', {}), **m.get('environment', {})})
            if ignored:
                say(f'  {name}: its settings for the native port are left out ({", ".join(ignored)})')
            for file in m.get('patches', []):
                xml = ET.parse(under(at, file)).getroot()
                if [i.text for i in xml.findall('./TitleID/ID')] != [title]:
                    raise ValueError(f'{name}: its changes to the program are for another edition of the game than {title}')
                for meta in xml.iter('Metadata'):
                    meta.set('Name', f'{name}: {meta.get("Name", "")}')
                    meta.set('isEnabled', 'true')
                    patch.append(meta)
            online = online and m['compatibility']['online'] == 'allowed'
        else:
            whole = {p.as_posix(): s for p, s in mod_content.mods.mod_files(at)}
        for target, source in whole.items():
            link(source, under(making / 'files', target))
            files[target] = 'files/' + target
        added += [(name, t, whole[t], list(whole)) for t in whole if racer_registry.update_number(t) is not None]
        item = catalog['entries'][name]
        mods.append({'id': name, **{k: item[k] for k in ('name', 'version', 'author')}})
        say(f'  mod: {item["name"]} {item["version"]}, by {item["author"]}')
    archives = view(roots, state / 'game')
    try:
        # racers of several mods: one list of them all, in place of the last mod's (scripts/racer_registry.py)
        merged = racer_registry.prepare(archives, making / 'merged', added, say)
        if merged:
            (making / files[merged]).unlink()
            shutil.move(under(making / 'merged', merged), making / files[merged])
        shutil.rmtree(making / 'merged', ignore_errors=True)
        made = mod_overlays.compose(archives, making / 'patched', entries, {})
    finally:
        shutil.rmtree(archives, ignore_errors=True)
    patched = {guest.removeprefix('/app0/'): f'patched/{p.name}' for guest, p in made.items()}
    program = ''
    if patch.find('Metadata') is not None:
        text = ET.tostring(patch, encoding='utf-8', xml_declaration=True)
        (making / 'program').mkdir()
        (making / 'program' / PROGRAM).write_bytes(text)
        program = hashlib.sha256(text).hexdigest()
    result = {'mods': mods, 'online': online, 'program': program, 'files': files, 'patched': patched}
    (making / 'mods.json').write_text(json.dumps(result, indent=1), encoding='utf-8')
    if ready.is_dir():
        keep_times(making / 'patched', ready / 'patched')
        shutil.rmtree(ready)
    making.rename(ready)
    # packages that are in use no more
    used = {i['sha256'] for i in catalog['entries'].values()}
    for p in long_path(state / 'mod-state/packages').iterdir():
        if p.name not in used:
            shutil.rmtree(p, ignore_errors=True)
    return result
