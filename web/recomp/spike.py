#!/usr/bin/env python3
"""Translates a program to WebAssembly and compares its functions with the original ones on this CPU.

python web/recomp/spike.py eboot.bin [--out web/out/spike] [--time]
Needs: Docker running, an x86-64 CPU with AVX, Python packages capstone and ziglang. The original code runs only in
a container without network that sees this folder and --out. Everything it makes stays in --out.
"""
import argparse, collections, concurrent.futures, math, os, pathlib, struct, subprocess, sys, time, importlib.util

import translate

HERE = pathlib.Path(__file__).resolve().parent
DOCKER_IMAGE = 'node:24-bookworm'  # Node and gcc
RECORD = struct.Struct('<2I3Q')    # harness.h: function, case, cycles, exact digest, digest with all NaNs alike
JOBS = 8
COMPILERS = max(1, (os.cpu_count() or 2) * 3 // 4)


def run(*args, env=None):
    p = subprocess.run([str(a) for a in args], capture_output=True, text=True, env=env)
    if p.returncode:
        sys.exit(f'{args[0]} failed ({p.returncode}):\n{(p.stderr or p.stdout)[:4000]}')


def box(out, command):
    """Runs a shell command in the container; its folder is out, this one is /recomp."""
    run('docker', 'run', '--rm', '--network', 'none', '--cap-drop', 'ALL', '-v', f'{HERE}:/recomp:ro', '-v', f'{out}:/out',
        '-w', '/out', DOCKER_IMAGE, 'sh', '-ec', command)


LIBC = pathlib.Path(importlib.util.find_spec('ziglang').origin).parent / 'lib/libc/include'
# the C++ headers need a target with a C library, of which only headers are used
CPLUSPLUS = ('-isystem', LIBC / 'wasm-wasi-musl', '-isystem', LIBC / 'generic-musl', '-std=c++23', '-fno-exceptions', '-fno-rtti', '-fno-threadsafe-statics', '-I', HERE / 'shim', '-I', HERE / 'shim/headers', '-I', HERE.parents[1] / 'gpu/shadps4')


HOSTED = ('-isystem', LIBC / 'wasm-wasi-musl', '-isystem', LIBC / 'generic-musl', '-std=gnu11', '-I', HERE / 'shim/c', '-I', HERE / 'shim/headers', '-I', HERE.parents[1], '-I', HERE.parent / 'out/deps')


def build(out, main='wasm.c', name='spike64.wasm', link=('--strip-all', '--initial-memory=805306368', '--max-memory=805306368'), extra=(), hosted=()):
    """code/func_N.c + main -> a module. extra: C++; hosted: C written for a C library, of which only headers are used"""
    cc = [sys.executable, '-m', 'ziglang', 'cc', '-target', 'wasm64-freestanding', '-O2', '-msimd128', '-matomics',
          '-mnontrapping-fptoint', '-mbulk-memory', '-msign-ext', '-fno-strict-aliasing', '-ffp-contract=off', '-w',
          '-fno-sanitize=all', '-g0', '-I', HERE, '-I', out]
    plus = ['wasm64-wasi' if x == 'wasm64-freestanding' else 'c++' if x == 'cc' else x for x in cc] + list(CPLUSPLUS)
    lib = ['wasm64-wasi' if x == 'wasm64-freestanding' else x for x in cc] + list(HOSTED)
    env = dict(os.environ, ZIG_GLOBAL_CACHE_DIR=str(out / 'cache'), ZIG_LOCAL_CACHE_DIR=str(out / 'cache'))
    files = [HERE / main] + sorted((out / 'code').glob('func_*.c')) + list(extra) + list(hosted)
    objects = [out / 'code' / f'{f.stem}.o' for f in files]
    # an object is kept while its source, the headers and the options are the same
    stamp, settings = out / 'code/options.txt', repr(cc)
    if not stamp.exists() or stamp.read_text() != settings:
        for o in objects:
            o.unlink(missing_ok=True)
        stamp.write_text(settings)
    headers = max(h.stat().st_mtime for h in HERE.glob('*.h'))
    table = max(h.stat().st_mtime for h in out.glob('*.h'))

    def fresh(source, o):
        newest = max(source.stat().st_mtime, headers, table if source.parent == HERE else 0)
        return source.suffix != '.cpp' and o.exists() and o.stat().st_mtime > newest  # the stamp has only C's options

    with concurrent.futures.ThreadPoolExecutor(COMPILERS) as pool:
        list(pool.map(lambda p: fresh(*p) or run(*(plus if p[0].suffix == '.cpp' else lib if p[0] in hosted else cc), '-c', p[0], '-o', p[1], env=env), zip(files, objects)))
    listing = out / 'objects.rsp'  # too many names for a Windows command line
    listing.write_text('\n'.join(f'"{o.as_posix()}"' for o in objects))
    # the linker itself: "zig cc" refuses a memory of 4 GB or more
    run(sys.executable, '-m', 'ziglang', 'wasm-ld', '-mwasm64', '--no-entry', '--export-memory', *link,
        f'@{listing.as_posix()}', '-o', out / name, env=env)


def spread(info, column):
    """Functions with a property, or that directly call one that has it, however far."""
    callers = collections.defaultdict(list)
    for f in info:
        for t in f[6]:
            callers[t].append(f[0])
    found, work = set(), [f[0] for f in info if f[column]]
    while work:
        a = work.pop()
        if a not in found:
            found.add(a)
            work += callers[a]
    return found


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('elf')
    ap.add_argument('--out', default=HERE.parent / 'out/spike', type=pathlib.Path)
    ap.add_argument('--time', action='store_true', help='also time the slowest functions')
    ap.add_argument('--reuse', action='store_true', help='with --time or alone: keep the module already built')
    args = ap.parse_args()
    out, start = args.out.resolve(), time.time()
    step = lambda text: print(f'[{time.time() - start:4.0f}s] {text}', flush=True)
    info, missing = translate.generate(args.elf, out, JOBS)
    done = sum(f[7] for f in info)
    step(f'translated {done} of {len(info)} functions, {sum(f[2] for f in info)} instructions; not yet: {dict(missing.most_common(20))}')
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        native = pool.submit(box, out, 'gcc -O2 -mavx -fPIE -pie -I/recomp -I. /recomp/native.c -o native')
        if not args.reuse:
            build(out)
        native.result()
    step(f'module: {(out / "spike64.wasm").stat().st_size / 1e6:.1f} MB from {sum(f[1] for f in info) / 1e6:.1f} MB of x86-64')
    shards = ' '.join(str(k) for k in range(JOBS))
    box(out, f'for k in {shards}; do ./native image.bin $k {JOBS} cpu$k.bin & done; wait')
    step('the CPU ran the original functions')
    box(out, f'for k in {shards}; do node --stack-size=3900 /recomp/run.mjs spike64.wasm image.bin cpu$k.bin wasm$k.bin & done; wait')
    step('WebAssembly ran the translated ones')
    approx, varies, indirect = spread(info, 3), spread(info, 4), spread(info, 5)
    absent = spread([(*f[:7], not f[7]) for f in info], 7)
    results, slowest, first = collections.defaultdict(collections.Counter), {}, {}
    for k in range(JOBS):
        a, b = (out / f'cpu{k}.bin').read_bytes(), (out / f'wasm{k}.bin').read_bytes()
        if len(a) != len(b):
            sys.exit('the two sides did not run the same cases')
        for (fn, n, cycles, exact, canon), (_, _, state, exact2, canon2) in zip(RECORD.iter_unpack(a), RECORD.iter_unpack(b)):
            v = 'trap' if state else 'same' if exact == exact2 else 'same but for NaN bits' if canon == canon2 else 'different'
            results[fn][v] += 1
            slowest[fn] = max(slowest.get(fn, (0, 0)), (cycles, n))
            if v in ('trap', 'different'):
                first.setdefault(fn, (v, n))
    verdicts, bad, good = collections.Counter(), [], []
    for fn, f in enumerate(info):
        r, a = results.get(fn), f[0]
        if not r:
            verdicts['no usable input'] += 1
        elif not (r['trap'] or r['different']):
            verdicts['same'] += 1
            good.append((slowest[fn][0], fn, slowest[fn][1]))
        elif a in absent:
            verdicts['not translated, or calls one that is not'] += 1
        elif a in varies:
            verdicts['different, reads the clock, the CPU model or thread data'] += 1
        elif a in approx:
            verdicts['different, uses rcp/rsqrt approximations'] += 1
        else:
            verdicts['WRONG'] += 1
            bad.append((hex(a), *first[fn], f[2], 'indirect' if a in indirect else ''))
    cases = sum(results.values(), collections.Counter())
    calls = {f[0] for f in info if f[6]}
    print('functions:', dict(verdicts))
    print('same results, among those that call others:', sum(info[g[1]][0] in calls for g in good))
    print('cases:', dict(cases))
    if bad:
        print('wrong (address, how, case, instructions):', sorted(bad, key=lambda x: x[3])[:25])
    if args.time:
        good.sort(reverse=True)
        plan = [(fn, n, max(200, min(20000, 3_000_000 // max(c, 1)))) for c, fn, n in good if 300 < c < 3_000_000][:600]
        (out / 'plan.bin').write_bytes(b''.join(struct.pack('<3I', *p) for p in plan))
        # one after the other: they are being timed
        box(out, './native image.bin plan.bin time_cpu.bin; node /recomp/run.mjs spike64.wasm image.bin plan.bin time_wasm.bin time')
        cpu, wasm = (list(struct.iter_unpack('<2d2Q', (out / f'time_{x}.bin').read_bytes())) for x in ('cpu', 'wasm'))
        rows = [(w[0] / c[0], c[0], info[p[0]][0] in calls) for p, c, w in zip(plan, cpu, wasm)
                if c[1] and w[1] and c[3] == w[3] and c[0] >= 40]  # shorter ones measure the harness, not the function
        for name, part in (('all', rows), ('without calls', [r for r in rows if not r[2]]), ('with calls', [r for r in rows if r[2]])):
            q = sorted(r[0] for r in part)
            if q:
                gm = math.exp(sum(math.log(max(x, .01)) for x in q) / len(q))
                print(f'time against the CPU, {name} ({len(q)} functions): geometric mean {gm:.2f}x, median {q[len(q) // 2]:.2f}x, '
                      f'10%-90% {q[len(q) // 10]:.2f}x-{q[len(q) * 9 // 10]:.2f}x, worst {q[-1]:.2f}x')
        step('timed')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
