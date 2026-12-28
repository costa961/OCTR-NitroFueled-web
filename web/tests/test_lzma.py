"""The archives' decoder (recomp/lzma.h) against Python's, on streams made here. Needs ziglang and Node 24 (in the path,
or named by NODE); skipped without them."""
import importlib.util, json, lzma, os, pathlib, random, shutil, subprocess, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
NODE = os.environ.get('NODE') or shutil.which('node')


def streams(count):
    """[lc, lp, pb, dictionary, where it is, bytes, where the plain text is, bytes], and all their bytes"""
    r, cases, blob = random.Random(5), [], b''
    words = [bytes(r.randrange(256) for _ in range(r.randrange(2, 40))) for _ in range(400)]
    for k in range(count):
        n = r.choice([1, 2, 17, 300, 5000, 32768, 200000])
        plain = [lambda: b''.join(r.choice(words) for _ in range(n // 2 + 1)), lambda: bytes(r.choice(b'ab') for _ in range(n)),
                 lambda: r.randbytes(n), lambda: bytes(n)][k % 4]()[:n]
        lc, lp = r.choice([(3, 0), (0, 0), (4, 0), (0, 2), (2, 2), (1, 3)])
        pb, size = r.randrange(5), r.choice([4096, 1 << 16, 1 << 20])
        packed = lzma.compress(plain, lzma.FORMAT_RAW, filters=[
            {'id': lzma.FILTER_LZMA1, 'dict_size': size, 'lc': lc, 'lp': lp, 'pb': pb, 'preset': r.choice([0, 6])}])
        cases.append([lc, lp, pb, size, len(blob), len(packed), len(blob) + len(packed), len(plain)])
        blob += packed + plain
    return cases, blob


@unittest.skipUnless(importlib.util.find_spec('ziglang') and NODE, 'needs ziglang and Node')
class Lzma(unittest.TestCase):
    def test_same_as_python(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            cases, blob = streams(60)
            (tmp / 'cases.json').write_text(json.dumps(cases))
            (tmp / 'cases.bin').write_bytes(blob)
            subprocess.run([sys.executable, '-m', 'ziglang', 'cc', '-target', 'wasm64-freestanding', '-O2', '-msimd128',
                            '-fno-strict-aliasing', '-fno-sanitize=all', '-w', '-nostdlib', '-I', str(HERE.parent / 'recomp'),
                            '-Wl,--no-entry', '-Wl,--initial-memory=33554432', str(HERE / 'lzma_main.c'),
                            '-o', str(tmp / 'lzma.wasm')], check=True)
            p = subprocess.run([NODE, str(HERE / 'lzma_test.mjs'), *(str(tmp / f) for f in ('lzma.wasm', 'cases.json', 'cases.bin'))],
                               capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)


if __name__ == '__main__':
    unittest.main()
