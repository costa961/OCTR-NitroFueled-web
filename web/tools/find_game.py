"""Finds your game in some folders: the base game, its update and your add-ons (DLC), wherever they are inside.

Only folders with sce_sys/param.sfo count (an extracted dump), and .pkg files of add-ons, of which only the open
header is read. web/page/find.mjs does the same in the browser.
"""
import os
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / 'scripts'))
from content_profile import describe_addon  # noqa: E402
from prepare import sfo  # noqa: E402


class NotFound(ValueError):
    pass


def find(folders):
    """{'title', 'roots': [update, base], 'addons': [(label, title)]}; the first folder that has a file wins."""
    games, others = [], []
    for start in folders:
        if not pathlib.Path(start).is_dir():
            raise NotFound(f'{start} is not a folder')
        for at, inner, names in os.walk(start):
            at = pathlib.Path(at)
            others += [at / n for n in names if n.lower().endswith('.pkg')]
            if (at / 'sce_sys/param.sfo').is_file():
                inner.clear()  # nothing else to look for inside a game
                try:
                    info = sfo((at / 'sce_sys/param.sfo').read_bytes())
                except (ValueError, IndexError):
                    continue
                if (at / 'eboot.bin').is_file():
                    games.append((at, info))
                else:
                    others.append(at)
    bases = [g for g in games if g[1].get('CATEGORY') == 'gd']
    if not bases:
        raise NotFound('no base game found: a folder with eboot.bin and sce_sys/param.sfo')
    title = bases[0][1]['TITLE_ID']
    updates = sorted((g for g in games if g[1].get('CATEGORY') == 'gp' and g[1].get('TITLE_ID') == title),
                     key=lambda g: g[1].get('APP_VER', ''), reverse=True)
    addons, sources = {}, {}
    for path in others:
        label, name, problem = describe_addon(path, title)
        if not problem:
            addons.setdefault(label, name)
            sources.setdefault(label, path)
    return {'title': title, 'name': bases[0][1].get('TITLE', title), 'version': (updates or bases)[0][1].get('APP_VER', ''),
            'roots': [g[0].resolve() for g in (*updates[:1], bases[0])], 'addons': sorted(addons.items()),
            'sources': [sources[k] for k in sorted(sources)]}


def describe(game):
    print(f"{game['name']} ({game['title']}), version {game['version']}" + ('' if len(game['roots']) > 1 else ', without its update'))
    for label, name in game['addons']:
        print(f'  add-on: {name} ({label})')


if __name__ == '__main__':
    try:
        describe(find(sys.argv[1:]))
    except NotFound as e:
        sys.exit(str(e))
