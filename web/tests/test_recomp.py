"""The translator against the real CPU, on our own functions (sample.c). Needs Docker running and ziglang; skipped
without them."""
import importlib.util, pathlib, shutil, subprocess, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent


def docker():
    return shutil.which('docker') and not subprocess.run(['docker', 'info'], capture_output=True).returncode


@unittest.skipUnless(importlib.util.find_spec('ziglang') and docker(), 'needs Docker running and ziglang')
class Recomp(unittest.TestCase):
    def test_same_results_as_the_cpu(self):
        with tempfile.TemporaryDirectory() as tmp:
            elf = pathlib.Path(tmp) / 'sample.elf'
            subprocess.run([sys.executable, '-m', 'ziglang', 'cc', '-target', 'x86_64-linux-gnu', '-mcpu=btver2', '-O2',
                            '-shared', '-nostdlib', '-fPIC', '-ffp-contract=off', '-fno-sanitize=all',
                            '-Wl,--eh-frame-hdr', '-funwind-tables', str(HERE / 'sample.c'), '-o', str(elf)], check=True)
            p = subprocess.run([sys.executable, str(HERE.parent / 'recomp/spike.py'), str(elf),
                                '--out', str(pathlib.Path(tmp) / 'out')], capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
            self.assertRegex(p.stdout, r"functions: \{'same': \d+\}")


if __name__ == '__main__':
    unittest.main()
