#!/usr/bin/env python3
"""Measures how hard an x86-64 ELF is to translate ahead of time to WebAssembly.

Usage: python web/tools/feasibility.py eboot.elf [--json report.json]

Reads a plain ELF, or a PS4 SELF whose segments are already plaintext (scripts/prepare.py's reader,
which refuses encrypted ones). Decrypts nothing. The report holds counts, never the program's code.
"""
import argparse, collections, concurrent.futures, json, os, pathlib, struct, sys

import capstone
from capstone import x86

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / 'scripts'))
from prepare import parse_self

PT_LOAD, PT_TLS, PT_EH_FRAME_HDR = 1, 7, 0x6474E550
# Instructions with no direct WebAssembly equivalent: the runtime has to provide them.
SPECIAL = {'cpuid', 'rdtsc', 'rdtscp', 'syscall', 'xgetbv', 'int3', 'ud2', 'mfence', 'lfence', 'sfence',
           'pause', 'ldmxcsr', 'stmxcsr', 'vldmxcsr', 'vstmxcsr'}


class BadInput(Exception):
    pass


def load(path):
    """The plain ELF inside path."""
    data = pathlib.Path(path).read_bytes()
    try:
        return bytes(parse_self(data)[0])
    except (ValueError, struct.error) as e:
        raise BadInput(str(e))


def segments(data):
    if data[:4] != b'\x7fELF':
        raise BadInput('not a plain ELF file (a .pkg or an encrypted eboot.bin cannot be analysed)')
    if len(data) < 64 or data[4] != 2 or data[5] != 1 or struct.unpack_from('<H', data, 18)[0] != 62:
        raise BadInput('not a little-endian x86-64 ELF')
    phoff, = struct.unpack_from('<Q', data, 0x20)
    size, count = struct.unpack_from('<HH', data, 0x36)
    if size != 56 or phoff + size * count > len(data):
        raise BadInput('damaged program headers')
    keys = ('type', 'flags', 'offset', 'va', 'pa', 'filesz', 'memsz', 'align')
    return [dict(zip(keys, struct.unpack_from('<IIQQQQQQ', data, phoff + 56 * i))) for i in range(count)]


def functions(data, segs):
    """(address, size) of each function, from the .eh_frame_hdr search table."""
    header = next((s for s in segs if s['type'] == PT_EH_FRAME_HDR), None)
    if header is None:
        raise BadInput('no .eh_frame_hdr: function boundaries are unknown')
    base, va = header['offset'], header['va']
    # version 1, count as udata4, table as datarel|sdata4: what compilers emit
    if data[base] != 1 or data[base + 2] != 0x03 or data[base + 3] != 0x3B:
        raise BadInput('unsupported .eh_frame_hdr encoding')
    count, = struct.unpack_from('<I', data, base + 8)
    found = set()
    for i in range(count):
        loc, fde = struct.unpack_from('<ii', data, base + 12 + 8 * i)
        fde_va = va + fde
        seg = next((s for s in segs if s['type'] in (PT_LOAD, PT_EH_FRAME_HDR)
                    and s['va'] <= fde_va and fde_va + 16 <= s['va'] + s['filesz']), None)
        if seg is None:
            raise BadInput(f'FDE {i} is outside the file')
        size, = struct.unpack_from('<I', data, fde_va - seg['va'] + seg['offset'] + 12)
        found.add((va + loc, size))
    return sorted(found)


def count(data, code, funcs):
    """Instruction counts of funcs: (totals, vector mnemonics, special instructions, partly decoded)."""
    md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
    md.detail = True
    n = collections.Counter()
    vector, special, partial = collections.Counter(), collections.Counter(), []
    for start, size in funcs:
        seg = next((s for s in code if s['va'] <= start and start + size <= s['va'] + s['filesz']), None)
        if seg is None:
            n['functions_outside_code'] += 1
            continue
        off = start - seg['va'] + seg['offset']
        end = start
        for ins in md.disasm(data[off:off + size], start):
            end = ins.address + ins.size
            n['instructions'] += 1
            name = ins.mnemonic.split()[-1]
            if x86.X86_PREFIX_LOCK in ins.prefix or (
                    name == 'xchg' and any(o.type == x86.X86_OP_MEM for o in ins.operands)):
                n['atomic'] += 1
            regs = [ins.reg_name(o.reg) for o in ins.operands if o.type == x86.X86_OP_REG]
            if any(r.startswith('ymm') for r in regs):
                n['simd_256'] += 1
                vector[name] += 1
            elif any(r.startswith('xmm') for r in regs):
                n['simd_128'] += 1
                vector[name] += 1
            if any(r.startswith('st(') for r in regs) or ins.group(x86.X86_GRP_FPU):
                n['x87'] += 1
            if any(o.type == x86.X86_OP_MEM and o.mem.segment in (x86.X86_REG_FS, x86.X86_REG_GS)
                   for o in ins.operands):
                n['tls_access'] += 1
            if name in SPECIAL:
                special[name] += 1
            if ins.group(capstone.CS_GRP_CALL) or ins.group(capstone.CS_GRP_JUMP):
                kind = 'call' if ins.group(capstone.CS_GRP_CALL) else 'jump'
                if ins.operands and ins.operands[0].type != x86.X86_OP_IMM:
                    n['indirect_' + kind] += 1
        if end != start + size:
            n['functions_not_fully_decoded'] += 1
            partial.append((start, size, end - start))
    return n, vector, special, partial


def _init(data, code):
    global _shared
    _shared = data, code


def _work(funcs):
    return count(*_shared, funcs)


def analyse(data, jobs=None):
    segs = segments(data)
    code = [s for s in segs if s['type'] == PT_LOAD and s['flags'] & 1]
    funcs = functions(data, segs)
    jobs = jobs or max(1, (os.cpu_count() or 2) // 2)  # half the CPU: the computer stays usable
    if len(funcs) < 5000 or jobs == 1:
        parts = [count(data, code, funcs)]
    else:
        chunks = [funcs[i:i + 2000] for i in range(0, len(funcs), 2000)]
        with concurrent.futures.ProcessPoolExecutor(jobs, initializer=_init, initargs=(data, code)) as pool:
            parts = list(pool.map(_work, chunks))
    n, vector, special = (sum((p[i] for p in parts), collections.Counter()) for i in range(3))
    partial = [f for p in parts for f in p[3]]
    keys = ('instructions', 'simd_128', 'simd_256', 'x87', 'atomic', 'tls_access', 'indirect_call',
            'indirect_jump', 'functions_outside_code', 'functions_not_fully_decoded')
    return {'functions': len(funcs), 'code_bytes': sum(size for _, size in funcs),
            'largest_function': max((size for _, size in funcs), default=0),
            'image_bytes': sum(s['memsz'] for s in segs if s['type'] == PT_LOAD),
            'tls_bytes': sum(s['memsz'] for s in segs if s['type'] == PT_TLS),
            **{k: n[k] for k in keys},
            'distinct_vector_mnemonics': len(vector), 'vector_mnemonics': dict(vector.most_common()),
            'special': dict(special.most_common()),
            'partial': {hex(a): [size, done] for a, size, done in partial}}


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('elf')
    ap.add_argument('--json', help='write the whole report here')
    args = ap.parse_args()
    try:
        report = analyse(load(args.elf))
    except (BadInput, OSError) as e:
        sys.exit(f'error: {e}')
    for key, value in report.items():
        if not isinstance(value, dict):
            print(f'{key:30} {value:>14,}')
    print('special:', ', '.join(f'{k} {v}' for k, v in report['special'].items()) or 'none')
    print('top vector:', ', '.join(f'{k} {v}' for k, v in list(report['vector_mnemonics'].items())[:20]) or 'none')
    if args.json:
        with open(args.json, 'w', encoding='utf-8') as f:
            json.dump(report, f, indent=2)


if __name__ == '__main__':
    main()
