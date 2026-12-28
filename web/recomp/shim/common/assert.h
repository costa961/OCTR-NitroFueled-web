#pragma once
#include "common/logging/log.h"
#define ASSERT(x) do { if (!(x)) __builtin_trap(); } while (0)
#define ASSERT_MSG(x, ...) ASSERT(x)
#define DEBUG_ASSERT(x) ((void)0)
#define DEBUG_ASSERT_MSG(x, ...) ((void)0)
#define UNREACHABLE() __builtin_trap()
#define UNREACHABLE_MSG(...) __builtin_trap()
