#!/usr/bin/env python3
"""Translates the linked program and its modules, and runs it from its entry point, without graphics.

python web/recomp/boot.py --node node.exe --root <update 1.21 folder> --root <base game folder> [--seconds 60]
Needs: a decrypted dump of your own, Python packages capstone and ziglang, Node 24. Everything it makes stays in --out.
"""
import argparse, hashlib, json, os, pathlib, shutil, struct, subprocess, sys, time

import gnm, options, spike, translate

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[1]


def link(out, roots):
    """The program, libc and libSceFios2 as one image: scripts/prepare.py and link_modules.py on copies."""
    game = out / 'game'
    find = lambda name: next(r / name for r in roots if (r / name).exists())
    for name in ('eboot.bin', 'sce_sys/param.sfo', *('sce_module/' + m for m in translate.Linked.MODULES)):
        (game / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(find(name), game / name)
    env = dict(os.environ, PYTHONIOENCODING='utf-8')
    spike.run(sys.executable, REPO / 'scripts/prepare.py', game, '--out', out, env=env)
    spike.run(sys.executable, REPO / 'scripts/link_modules.py', game, '--out', out, '--modules', *translate.Linked.MODULES, env=env)
    spike.run(sys.executable, REPO / 'tools/gen_import_names.py', '--out', out, env=env)


def same(a, b):
    return b.exists() and a.read_bytes() == b.read_bytes()


def atrac9():
    """The sound decoder's source: the repository's submodule, or a copy of the same version in out/deps."""
    for folder in (REPO / 'third_party/LibAtrac9', HERE.parent / 'out/deps/third_party/LibAtrac9'):
        files = sorted((folder / 'C/src').glob('*.c'))
        if files:
            return files
    sys.exit('third_party/LibAtrac9 is empty: git submodule update --init third_party/LibAtrac9')


def parameters(out):
    sfo = (out / 'game/sce_sys/param.sfo').read_bytes()
    keys, data, count = struct.unpack_from('<3I', sfo, 8)
    values = {}
    for k in range(count):
        key, _, length, _, at = struct.unpack_from('<HHIII', sfo, 20 + 16 * k)
        values[sfo[keys + key:].split(b'\0')[0].decode()] = sfo[data + at:data + at + length]
    return values


def title(out):
    return parameters(out)['TITLE_ID'].rstrip(b'\0').decode()


def boot_table(out):
    program = translate.Linked(out)
    names = {}
    for line in (out / 'import_names.txt').read_text(encoding='utf-8').splitlines():
        if line and line[0] != '#':
            nid, library, symbol = line.split()[:3]
            names[f'{nid}#{library}'] = symbol
    host = dict(zip('bzQExy189ZI 8G2LB+A3rzg tsvEmnenz48 uMei1W9uyNo H2e8t5ScQGc 3GPpjQdAMTw 9rAeANT2tyE 2emaaluWzUw '
                    '8zTFvBIAIN8 Q3VBxCXhUHs +P6FRGH4LfA DfivPArhucg j4ViWNHEgww'.split(),
                    '_init_env atexit __cxa_atexit exit __cxa_finalize __cxa_guard_acquire __cxa_guard_release '
                    '__cxa_guard_abort memset memcpy memmove memcmp strlen'.split()))
    rows = [(n, host.get(n.split('#')[0]) or names.get(n, '?')) for n in program.names]
    values = parameters(out)
    params = [3] + [int.from_bytes(values.get(f'USER_DEFINED_PARAM_{k}', b''), 'little') for k in range(1, 5)]
    text = (f'#define TITLE_ID "{title(out)}"\nstatic const uint32_t APP_PARAMS[5]={{{",".join(map(str, params))}}};\n'
            f'#define NIMPORTS {len(rows)}\n#define STUBS UINT64_C({program.STUBS:#x})\n#define DATA UINT64_C({program.DATA:#x})\n'
            f'#define ENTRY UINT64_C({program.entry:#x})\n#define PROCPARAM UINT64_C({program.procparam:#x})\n'
            f'#define NMODULES {len(program.modules)}\n{"#define COOP 1" if translate.coop(program.image) else ""}\n'
            f'static const uint64_t MAIN_TLS[4]={{{",".join(map(str, program.tls))}}};\n'
            f'static const uint64_t MODULES[][7]={{{",".join("{" + ",".join(map(str, m)) + "}" for m in program.modules)}}};\n'
            'static const char *const IMPORTS[][2]={\n' + ''.join(f'{{"{a}","{b}"}},\n' for a, b in rows) + '};\n')
    translate._write(out / 'boot_table.h', text)
    code, done = gnm.generate([(n.split('#')[0], s) for n, s in rows if n.endswith('#libSceGnmDriver')])
    translate._write(out / 'code/gnm.cpp', code)
    translate._write(out / 'gnm_imports.h', ''.join(f'E({s},gnm_{s})\n' for s in done))


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--root', action='append', required=True, type=pathlib.Path)
    ap.add_argument('--node', default='node')
    ap.add_argument('--out', default=HERE.parent / 'out/boot', type=pathlib.Path)
    ap.add_argument('--shaders', default=HERE.parent / 'out/shaders', type=pathlib.Path, help='made by web/shaders/translate.py and wgsl.py')
    ap.add_argument('--mods', type=pathlib.Path, action='append', default=[], help="a folder of patches (*.xml, the native port's format) to build in")
    ap.add_argument('--seconds', type=int, default=60)
    ap.add_argument('--keep', action='store_true', help='keep the translated code: only the runtime changed')
    ap.add_argument('--build-only', action='store_true', help='make it, do not run it')
    args = ap.parse_args()
    out, start = args.out.resolve(), time.time()
    shutil.copyfile(args.shaders / 'shader_table.h', out / 'shader_table.h') if not same(args.shaders / 'shader_table.h', out / 'shader_table.h') else None
    if args.keep:
        boot_table(out)
    else:
        link(out, args.root)
        options.save(out, title(out), args.mods)
        info, missing = translate.generate(str(out), out, spike.JOBS)
        print(f'[{time.time() - start:4.0f}s] translated {sum(f[7] for f in info)} of {len(info)} functions; not yet: {dict(missing.most_common(6))}')
        boot_table(out)
    spike.build(out, 'boot.c', 'boot.wasm', extra=[out / 'code/gnm.cpp', HERE / 'detile.cpp', HERE / 'coop.c'], hosted=[HERE / 'ajm.c', *atrac9()], link=(
        '--import-memory', '--shared-memory', '--initial-memory=1610612736', '--max-memory=8589934592',
        '--export=__stack_pointer', '-z', 'stack-size=1048576'))
    print(f'[{time.time() - start:4.0f}s] module: {(out / "boot.wasm").stat().st_size / 1e6:.0f} MB', flush=True)
    # so that the page can tell whether a game is the one this was made from
    translate._write(out / 'made_from.json', json.dumps({'title': (out / 'boot_table.h').read_text(encoding='utf-8').split('"')[1],
                                                         'eboot': hashlib.sha256((out / 'game/eboot.bin').read_bytes()).hexdigest(),
                                                         'options': {f: sorted(v) for f, v in options.load(out)[0].items()} | ({'coop': [1]} if '#define COOP' in (out / 'boot_table.h').read_text(encoding='utf-8') else {})}))
    if args.build_only:
        return 0
    return subprocess.run([args.node, str(HERE / 'boot.mjs'), str(out), str(args.seconds), *map(str, args.root)]).returncode


if __name__ == '__main__':
    sys.exit(main())
