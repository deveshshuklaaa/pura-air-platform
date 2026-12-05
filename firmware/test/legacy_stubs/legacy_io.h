#pragma once
#include <cstdint>
#include <vector>
namespace legacy_io {
extern uint64_t now;
extern bool scdFresh;
extern float co2, temperature, humidity;
extern int raw, uart, baud, rx, tx, sda, scl;
extern std::vector<uint8_t> bytes;
}
