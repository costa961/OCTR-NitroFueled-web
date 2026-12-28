#pragma once
#include "common/types.h"
namespace Libraries::Kernel {
using OrbisKernelEqueue = s64;
struct OrbisKernelEvent { u64 ident; s16 filter; u16 flags; u32 fflags; u64 data; void* udata; };
}
