#pragma once
#include "legacy_io.h"
struct LegacyWire {
  void begin(int sda, int scl) { legacy_io::sda=sda; legacy_io::scl=scl; }
};
extern LegacyWire Wire;
