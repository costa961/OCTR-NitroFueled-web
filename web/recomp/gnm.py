"""The graphics driver functions that only write command packets, taken from the native port's source at build time
(gpu/shadps4/core/libraries/gnmdriver/gnmdriver.cpp), each with an adapter from the translated code's registers."""
import pathlib, re

REPO = pathlib.Path(__file__).resolve().parents[2]
SOURCE = REPO / 'gpu/shadps4/core/libraries/gnmdriver/gnmdriver.cpp'
# what talks to the GPU, to event queues or to the port's renderers: boot_services.h has its own
OWN = re.compile(r'Submit|DingDong(?!Marker)|EqEvent|ComputeQueue|TessellationFactorRing')
HELPERS = ('enum ShaderStages', 'static inline u32* WriteTrailingNop(u32* cmdbuf, u32 data', 'template <u32 data_block_size>\nstatic inline u32* WriteTrailingNop',
           'static inline u32* ClearContextState')


def block(text, start):
    depth = 0
    for k in range(text.index('{', start), len(text)):
        depth += {'{': 1, '}': -1}.get(text[k], 0)
        if not depth:
            return text[start:k + 1]


def generate(imports):
    """imports: (NID, symbol) of libSceGnmDriver. Returns (C++ source, names provided)."""
    text = SOURCE.read_text(encoding='utf-8')
    by_nid = dict(re.findall(r'LIB_FUNCTION\(\s*"([^"]+)",\s*"[^"]*",\s*\d+,\s*"[^"]*",\s*(\w+)\)', text))
    out, adapters, done = [], [], []
    for nid, symbol in imports:
        name = by_nid.get(nid)
        m = name and re.search(rf'^([\w:]+) PS4_SYSV_ABI {name}\(([^)]*)\)\s*\{{', text, re.M)
        if not m or OWN.search(name):
            continue
        body = block(text, m.start())
        if 'STUBBED' in body:
            continue  # not written in the port either
        guard = body.find('BbGuardDraw(')
        if guard >= 0:
            body = body[:guard] + body[guard + len(block(body, guard)):].replace(');', '', 1)
        body = re.sub(r'^\s*Bb\w+::[^;]*;\n', '', body, flags=re.M)
        if re.search(r'\bBb\w+|liverpool|EmulatorSettings', body):
            continue
        out.append(body)
        parameters = [p.strip() for p in m[2].replace('\n', ' ').split(',') if p.strip()]
        values = []
        for k, p in enumerate(parameters):
            kind = p if re.fullmatch(r'[su]\d+', p) else re.match(r'(.*[\s*&])\w+(\[\])?$', p)[1].strip()
            at = f'c->gpr[{(7, 6, 2, 1, 8, 9)[k]}]' if k < 6 else f'*(uint64_t*)(c->gpr[4]+{8 * (k - 5)})'
            values.append(f'({kind}){at}')
        call = f'Libraries::GnmDriver::{name}({",".join(values)})'
        returned = {'void': f'{call};return 0;', 'VAddr': f'return {call};'}.get(m[1], f'return (uint32_t){call};')
        draw = {'sceGnmDrawIndex': 'gfx_draw_index(c->gpr[2],c->gpr[1]);', 'sceGnmDrawIndexAuto': 'gfx_draw_auto(c->gpr[2]);',
                'sceGnmDrawIndexOffset': 'gfx_draw_offset(c->gpr[1],c->gpr[2]);'}.get(name, f'gfx_draw_unsupported("{name}");' if name.startswith('sceGnmDraw') and 'Init' not in name else '')
        adapters.append(f'extern "C" uint64_t gnm_{symbol}(Ctx*c){{(void)c;{draw}{returned}}}')
        done.append(symbol)
    helpers = [block(text, text.index(h)) + ';' for h in HELPERS]
    for c in re.findall(r'^static constexpr (?:std::array indirect_sgpr|bool UseNeo|u32 tessellation_off)[^;]*;', text, re.M):
        helpers.insert(0, c)
    return ('#include "harness.h"\n#include <cstring>\n#include <array>\n#include <chrono>\n#include <span>\n#include "core/libraries/gnmdriver/gnm_error.h"\n'
            '#include "core/libraries/gnmdriver/gnmdriver_init.h"\n#include "video_core/amdgpu/pm4_cmds.h"\n'
            '#undef IMAGE\n#undef STACK\n#define PS4_SYSV_ABI\n'
            'namespace VideoOut{int sceVideoOutGetBufferLabelAddress(int,uintptr_t*);}\n'
            'extern "C" {int video_labels(uint64_t*);void gfx_draw_index(uint32_t,uint64_t);void gfx_draw_auto(uint32_t);void gfx_draw_offset(uint32_t,uint32_t);void gfx_draw_unsupported(const char*);}\nint VideoOut::sceVideoOutGetBufferLabelAddress(int,uintptr_t*a){return video_labels((uint64_t*)a);}\n'
            'namespace Libraries::GnmDriver{\nusing namespace AmdGpu;\nusing namespace Libraries::Kernel;\n'
            'static constexpr bool sceKernelIsNeoMode(){return false;}\n' +
            '\n'.join(helpers + out) + '\n}\n' + '\n'.join(adapters) + '\n'), done
