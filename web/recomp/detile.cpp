// The console's texture layouts -> rows, for the renderer (web/page/gpu.mjs): the native port's own code.
#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <tuple>
#include "../../gpu/shadps4/video_core/amdgpu/tiling.cpp"
#include "../../gpu/shim/d3d11/tiling.cpp"
#define EXPORT(n) extern "C" __attribute__((export_name(#n)))
EXPORT(detile_micro) void detile_micro(uint64_t from, uint64_t to, uint32_t bytes, uint32_t row, uint32_t width, uint32_t height) {
    D3dTiling::DetileMicro(bytes, (const std::uint8_t*)from, row, width, height, (std::uint8_t*)to);
}
// the size of a macro tiled level: row, rows and bytes at `out`; 0 if this tiling is not one of them
EXPORT(macro_size) int macro_size(uint32_t tiling, uint32_t pitch, uint32_t height, uint32_t bytes, uint32_t* out) {
    if (!D3dTiling::MacroSupported(tiling)) return 0;
    std::uint64_t size;
    D3dTiling::MacroSize(tiling, pitch, height, bytes, out, out + 1, &size);
    out[2] = (uint32_t)size;
    return 1;
}
EXPORT(detile_macro) void detile_macro(uint32_t tiling, uint32_t bytes, uint64_t from, uint32_t size, uint32_t row, uint32_t rows, uint32_t width, uint32_t height, uint64_t to) {
    D3dTiling::DetileMacro(tiling, bytes, (const std::uint8_t*)from, size, row, rows, width, height, (std::uint8_t*)to);
}
