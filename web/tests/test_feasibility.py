"""python -m unittest discover -s web/tests -v   (uses a small ELF made here, no game files)"""
import pathlib, struct, sys, tempfile, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'tools'))
import feasibility

FUNCS = [
    bytes.fromhex('c5fc58c1' 'c5f858c1' 'c3'),          # vaddps ymm; vaddps xmm; ret
    bytes.fromhex('f00fc107' 'ffd0' 'ffe0'),            # lock xadd [rdi],eax; call rax; jmp rax
    bytes.fromhex('64488b042500000000' '0f31' 'd9e8' 'c3'),  # mov rax,fs:[0]; rdtsc; fld1; ret
    bytes.fromhex('8707' '87c8' 'c3'),                  # xchg [rdi],eax (atomic); xchg eax,ecx (not); ret
]


def make_elf(funcs=FUNCS):
    base, code_off, hdr_off = 0x400000, 0x1000, 0x2000
    code, starts = b'', []
    for f in funcs:
        starts.append(base + code_off + len(code))
        code += f
    fde_off = hdr_off + 12 + 8 * len(funcs)
    hdr = b'\x01\x1b\x03\x3b' + struct.pack('<iI', 0, len(funcs))
    fdes = b''
    for i, (s, f) in enumerate(zip(starts, funcs)):
        hdr += struct.pack('<ii', s - (base + hdr_off), fde_off + 16 * i - hdr_off)
        fdes += struct.pack('<IIiI', 12, 0, 0, len(f))
    total = fde_off + len(fdes)
    phs = struct.pack('<IIQQQQQQ', 1, 5, 0, base, base, total, total + 0x500, 0x1000)
    phs += struct.pack('<IIQQQQQQ', 0x6474E550, 4, hdr_off, base + hdr_off, 0, len(hdr), len(hdr), 4)
    eh = b'\x7fELF\x02\x01\x01' + bytes(9) + struct.pack('<HHIQQQIHHHHHH', 2, 62, 1, starts[0], 64, 0, 0,
                                                     64, 56, 2, 0, 0, 0)
    return ((eh + phs).ljust(code_off, b'\0') + code).ljust(hdr_off, b'\0') + hdr + fdes


class Feasibility(unittest.TestCase):
    def test_counts(self):
        r = feasibility.analyse(make_elf())
        want = dict(functions=4, instructions=13, simd_128=1, simd_256=1, x87=1, atomic=2, tls_access=1,
                    indirect_call=1, indirect_jump=1, functions_not_fully_decoded=0, functions_outside_code=0,
                    special={'rdtsc': 1}, code_bytes=sum(map(len, FUNCS)))
        self.assertEqual({k: r[k] for k in want}, want)

    def test_undecodable_function_is_reported(self):
        self.assertEqual(feasibility.analyse(make_elf([b'\x06\xc3']))['functions_not_fully_decoded'], 1)

    def test_refuses_other_files(self):
        for data in (b'\x7fCNT' + bytes(100), b'', b'\x7fELF'):
            with self.assertRaises(feasibility.BadInput):
                feasibility.analyse(data)

    def self_file(self, flags):
        elf = make_elf()
        ph = [struct.unpack_from('<IIQQQQQQ', elf, 64 + 56 * i) for i in range(2)]
        head = 32 + 32 * 2 + 64 + 56 * 2
        out, off, body = b'O\x15=\x1d'.ljust(24, b'\0') + struct.pack('<HHI', 2, 0, 0), head, b''
        for i, p in enumerate(ph):
            out += struct.pack('<QQQQ', flags | i << 20, off, p[5], p[5])
            body += elf[p[2]:p[2] + p[5]]
            off += p[5]
        path = pathlib.Path(tempfile.mkdtemp()) / 'eboot.bin'
        path.write_bytes(out + elf[:64 + 112] + body)
        return path

    def test_plaintext_self(self):
        self.assertEqual(feasibility.analyse(feasibility.load(self.self_file(0x800)))['functions'], 4)

    def test_encrypted_self_is_refused(self):
        with self.assertRaisesRegex(feasibility.BadInput, 'encrypted'):
            feasibility.load(self.self_file(0x802))


if __name__ == '__main__':
    unittest.main()
