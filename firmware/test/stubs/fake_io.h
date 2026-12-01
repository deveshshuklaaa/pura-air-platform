#pragma once
#include <algorithm>
#include <cstdint>
#include <vector>

// Host-only synthetic transport; these headers never enter a PlatformIO build.
namespace fake {
extern bool uartOk, wireOk;
extern unsigned uartCalls, uartReads, uartDeletes, flushes;
extern unsigned wireCalls, commands, adcCalls;
extern int adcValue;
extern std::vector<uint8_t> uartBytes, wireBytes;
inline void reset() {
  uartOk = wireOk = true;
  uartCalls = uartReads = uartDeletes = flushes = wireCalls = commands = adcCalls = 0;
  adcValue = 0; uartBytes.clear(); wireBytes.clear();
}
}
