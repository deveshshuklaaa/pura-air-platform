#pragma once
#include "legacy_io.h"
#include <cstddef>
#include <algorithm>
using std::max;
constexpr int INPUT = 0;
constexpr int SERIAL_8N1 = 1;
inline unsigned long millis() { return static_cast<unsigned long>(legacy_io::now); }
inline void pinMode(int, int) {}
inline int analogRead(int) { return legacy_io::raw; }
inline void delay(unsigned long ms) { legacy_io::now += ms; }
struct LegacyConsole {
  void begin(int) {}
  void println() {}
  template<class T> void print(const T&) {}
  template<class T> void println(const T&) {}
};
extern LegacyConsole Serial;
