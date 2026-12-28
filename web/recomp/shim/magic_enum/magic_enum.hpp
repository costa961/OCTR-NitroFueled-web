// only names for messages come from this library in what is compiled here
#pragma once
#include <string_view>
namespace magic_enum { template <class T> constexpr std::string_view enum_name(T) { return {}; } }
