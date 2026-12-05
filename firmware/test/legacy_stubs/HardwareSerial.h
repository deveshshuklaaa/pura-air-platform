#pragma once
#include "Arduino.h"
class HardwareSerial {
 public:
  explicit HardwareSerial(int port) : port_(port) {}
  void begin(int baud, int, int rx, int tx) {
    legacy_io::uart=port_; legacy_io::baud=baud; legacy_io::rx=rx; legacy_io::tx=tx;
  }
  int available() const { return static_cast<int>(legacy_io::bytes.size()); }
  int read() {
    if (legacy_io::bytes.empty()) return -1;
    const int b=legacy_io::bytes.front(); legacy_io::bytes.erase(legacy_io::bytes.begin()); return b;
  }
  size_t readBytes(uint8_t* dest, size_t size) {
    size_t n=0; while(n<size && available()) dest[n++]=static_cast<uint8_t>(read()); return n;
  }
 private:
  int port_;
};
