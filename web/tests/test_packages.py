"""python -m unittest web/tests/test_packages.py: the mod packages for the browser (web/tools/packages.py) and what
web/play.py serves of them, with a little made-up game. Nothing of the real one is needed."""
import hashlib, json, pathlib, struct, sys, tempfile, unittest, zipfile

WEB = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(WEB), str(WEB / 'tools')]
import packages, play  # noqa: E402
import archive_patch  # noqa: E402
from archive_reader import Archive  # noqa: E402

digest = lambda data: hashlib.sha256(data).hexdigest()
FILES = {'a/one.igz': b'one' * 1000, 'b/two.igz': b'two' * 3000, 'c/three.lng': b'three' * 50}


def pak(files):
    """An IGA v13 archive with these files, not compressed."""
    rows = sorted((archive_patch.path_hash(n), n, d) for n, d in files.items())
    n, at, data, records = len(rows), 0x800, b'', b''
    for k, (_, _, d) in enumerate(rows):
        records += struct.pack('<4I', at + len(data), k << 8, len(d), 0xFFFFFFFF)
        data += d + bytes(-len(d) % 0x800)
    texts, names = b'', b''
    for _, name, _ in rows:
        names += struct.pack('<I', 4 * n + len(texts))
        texts += b'temporary/octane/data/ps4/output/' + name.encode() + b'\0' + name.encode() + b'\0' + bytes(4)
    head = bytearray(0x38)
    struct.pack_into('<5I', head, 0, 0x1A414749, 13, 20 * n, n, 0x800)
    struct.pack_into('<II', head, 0x14, 0xFFFFFFFF // n, n)
    struct.pack_into('<QI', head, 0x28, at + len(data), len(names + texts))
    index = bytes(head) + b''.join(struct.pack('<I', r[0]) for r in rows) + records
    return index + bytes(0x800 - len(index)) + data + names + texts


def package(path, name, operations=(), payloads=None, caps=(), **more):
    files = {'octr-mod.required': b'OCTR Mod Package 2\n', **(payloads or {})}
    about = {'schemaVersion': 2, 'id': name, 'name': name.title(), 'version': '1.0.0', 'author': 'nobody', 'description': 'a test',
             'requiresCapabilities': list(caps), 'compatibility': {'online': 'allowed'}, 'operations': list(operations),
             'files': [{'file': n, 'sha256': digest(d), 'bytes': len(d)} for n, d in files.items()], **more}
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('mod.json', json.dumps(about))
        for n, d in files.items():
            z.writestr(n, d)


class Packages(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        at = pathlib.Path(self.temporary.name).resolve()
        self.out, self.mods, update, base = at / 'out', at / 'mods', at / 'update', at / 'base'
        for d in (self.out, self.mods, update / 'archives', base / 'archives'):
            d.mkdir(parents=True)
        (update / 'archives/update.pak').write_bytes(pak(FILES))
        (base / 'archives/update.pak').write_bytes(b'the older one')
        (base / 'music.snd').write_bytes(b'old music')
        self.game = {'title': 'CUSA14876', 'version': '01.21', 'roots': [update, base]}
        archive = Archive(update / 'archives/update.pak')
        self.index = {f['path']: f['index'] for f in archive.files}
        archive.data.close(), archive._file.close()
        self.before = {p: p.read_bytes() for r in (update, base) for p in r.rglob('*') if p.is_file()}

    def prepare(self, extras=()):
        return packages.prepare(self.game, self.mods, self.out, extras, lambda text: None)

    def entry(self, asset, new, payload='new.bin'):
        return {'kind': 'archive_asset', 'archive': 'update.pak', 'asset': asset, 'index': self.index[asset],
                'original_sha256': digest(FILES[asset]), 'patched_sha256': digest(new), 'payload': payload}

    def served(self, name):
        _, f, _ = play.opened.__wrapped__(tuple(self.game['roots']), name, play.Mods(self.out))
        size = f.seek(0, 2)
        f.seek(0)
        data = f.read(size)
        self.addCleanup(f.close)
        return data

    def entries(self, data):
        file = self.out / 'served.pak'
        file.write_bytes(data)
        archive = Archive(file)
        try:
            return {f['path']: bytes(archive.extract(f)) for f in archive.files}
        finally:
            archive.data.close(), archive._file.close()

    def test_two_in_one_archive_and_files(self):
        one, two = b'ONE' * 5000, b'2' * 17
        package(self.mods / 'first.zip', 'first', [self.entry('a/one.igz', one),
                {'kind': 'game_file', 'target': 'music.snd', 'original_sha256': digest(b'old music'), 'patched_sha256': digest(b'new'), 'payload': 'm'}],
                {'new.bin': one, 'm': b'new'}, ('archive-assets', 'game-files'))
        package(self.mods / 'second.zip', 'second', [self.entry('b/two.igz', two)], {'new.bin': two}, ('archive-assets',))
        r = self.prepare()
        self.assertEqual([m['id'] for m in r['mods']], ['first', 'second'])
        self.assertEqual((r['program'], r['online']), ('', True))
        self.assertEqual(self.entries(self.served('archives/update.pak')), {**FILES, 'a/one.igz': one, 'b/two.igz': two})
        self.assertEqual(self.served('music.snd'), b'new')
        self.assertEqual({p: p.read_bytes() for p in self.before}, self.before, "the user's game was changed")

    def test_pieces(self):
        new = bytes(range(256)) * 40
        package(self.mods / 'm.zip', 'm', [self.entry('a/one.igz', new)], {'new.bin': new}, ('archive-assets',))
        self.prepare()
        whole, (_, f, _) = self.served('archives/update.pak'), play.opened.__wrapped__(tuple(self.game['roots']), 'archives/update.pak', play.Mods(self.out))
        self.addCleanup(f.close)
        for at in range(0, len(whole) + 100, 333):
            f.seek(at)
            self.assertEqual(f.read(1000), whole[at:at + 1000])
        self.assertEqual(play.Mods(self.out).size(self.game['roots'][0] / 'archives/update.pak', 'archives/update.pak'), len(whole))

    def test_plain_pak(self):
        (self.mods / 'update3.pak').write_bytes(pak({'x.igz': b'x'}))
        r = self.prepare()
        self.assertEqual(list(r['files']), ['archives/update3.pak'])
        self.assertEqual(self.served('archives/update3.pak'), pak({'x.igz': b'x'}))

    def test_refused(self):
        new = b'n'
        package(self.mods / 'a.zip', 'a', [self.entry('a/one.igz', new)], {'new.bin': new}, ('archive-assets',))
        package(self.mods / 'b.zip', 'b', [self.entry('a/one.igz', new)], {'new.bin': new}, ('archive-assets',))
        with self.assertRaisesRegex(ValueError, 'do not go together'):
            self.prepare()
        (self.mods / 'b.zip').unlink()
        package(self.mods / 'a.zip', 'a', [{**self.entry('a/one.igz', new), 'original_sha256': '0' * 64}], {'new.bin': new}, ('archive-assets',))
        with self.assertRaisesRegex(ValueError, 'checksum'):
            self.prepare()
        (self.mods / 'a.zip').write_bytes(b'not a zip')
        with self.assertRaisesRegex(ValueError, 'a.zip'):
            self.prepare()

    def test_program_and_alone(self):
        xml = b'''<Patch><TitleID><ID>CUSA14876</ID></TitleID><Metadata Name="p" AppVer="01.21" AppElf="eboot.bin"><PatchList>
            <Line Type="bytes" Address="0x400000" Value="90" Signature="00"/></PatchList></Metadata></Patch>'''
        package(self.mods / 'p.zip', 'p', (), {'p.xml': xml}, ('xml-patches',), patches=['p.xml'], compatibility={'online': 'offline-only'})
        r = self.prepare()
        self.assertFalse(r['online'])
        self.assertTrue(r['program'] and (self.out / 'mods/program' / packages.PROGRAM).is_file())
        self.assertEqual(self.prepare()['program'], r['program'], 'the same mods, another program')
        package(self.mods / 'p.zip', 'p', (), {'p.xml': xml.replace(b'14876', b'13795')}, ('xml-patches',), patches=['p.xml'])
        with self.assertRaisesRegex(ValueError, 'another edition'):
            self.prepare()

    def test_taken_away(self):
        (self.mods / 'update3.pak').write_bytes(pak({'x.igz': b'x'}))
        self.prepare()
        (self.mods / 'update3.pak').unlink()
        self.assertIsNone(self.prepare())
        self.assertEqual(play.Mods(self.out).names, [])

    def test_same_time(self):
        new = b'n' * 99
        package(self.mods / 'm.zip', 'm', [self.entry('a/one.igz', new)], {'new.bin': new}, ('archive-assets',))
        time = lambda r: (self.out / 'mods' / r['patched']['archives/update.pak']).stat().st_mtime_ns
        self.assertEqual(time(self.prepare()), time(self.prepare()), 'browsers would ask for it again')


if __name__ == '__main__':
    unittest.main()
