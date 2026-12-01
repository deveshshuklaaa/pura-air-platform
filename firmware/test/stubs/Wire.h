#pragma once
#include "fake_io.h"
struct HostWire {
  bool begin(int, int, unsigned) { ++fake::wireCalls; return fake::wireOk; }
  void setTimeOut(int) {}
  void beginTransmission(uint8_t) { ++fake::commands; }
  void write(uint8_t) {}
  int endTransmission() { return 0; }
  size_t requestFrom(uint8_t, uint8_t) { return fake::wireBytes.size(); }
  bool available() { return !fake::wireBytes.empty(); }
  uint8_t read() { const auto b = fake::wireBytes.front(); fake::wireBytes.erase(fake::wireBytes.begin()); return b; }
};
extern HostWire Wire;
