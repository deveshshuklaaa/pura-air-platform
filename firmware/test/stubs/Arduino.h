#pragma once
#include "fake_io.h"
constexpr int ADC_11db = 3;
inline void analogReadResolution(int) {}
inline void analogSetPinAttenuation(int, int) {}
inline int analogRead(int) { ++fake::adcCalls; return fake::adcValue; }
