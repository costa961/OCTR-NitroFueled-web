"""The game's PS4 shaders -> HLSL, with the port's own translator (third_party/gcn2hlsl).

The first half of the web version's shaders: archives/shaders_ps4.pak and the few programs kept in
eboot.bin, as tools/shaders/build_d3d11.py does, but the game may be in several folders (an update over
the base game). wgsl.py does the second half. Everything made stays in <out>.

usage: python translate.py <out> <game folder>...      (the first folder that has a file wins)
"""
import json
import os
import sys
import time
from pathlib import Path

os.environ["GCN2HLSL_D3D11"] = "1"  # WebGPU's views have no channel order either: the shader applies it
os.environ["GCN2HLSL_NO_FXC"] = "1"
ROOT = Path(__file__).resolve().parents[2]
for folder in (ROOT/"tools/shaders", ROOT/"third_party/gcn2hlsl"):
    sys.path.insert(0, str(folder))


def find(roots, name):
    for root in roots:
        if (Path(root)/name).is_file():
            return str(Path(root)/name)
    raise SystemExit(f"{name} is in none of the game's folders")


def main(argv):
    import build_spirv
    import export_shaders
    import gcn2hlsl
    from setup_shaders import extract_shader_pak
    out, roots = Path(argv[0]), argv[1:]
    igz, gcn, hlsl = (out/name for name in ("igz", "gcn", "hlsl"))
    for folder in (igz, gcn, hlsl):
        folder.mkdir(parents=True, exist_ok=True)
    start = time.time()
    if not (gcn/"complete").exists():
        print(extract_shader_pak(find(roots, "archives/shaders_ps4.pak"), str(igz)), "files")
        export_shaders.main(str(igz), str(gcn))
        print(build_spirv.find_runtime_shaders(gcn2hlsl.__file__.rsplit(os.sep, 1)[0], find(roots, "eboot.bin"),
                                               str(gcn)), "from eboot.bin")
        (gcn/"complete").touch()
    gcn2hlsl.main(str(gcn), str(hlsl))
    good = sum(1 for r in json.loads((hlsl/"results.json").read_text()).values() if r["ok"])
    print(f"{good} shaders, {time.time() - start:.0f} s")


if __name__ == "__main__":
    main(sys.argv[1:])
