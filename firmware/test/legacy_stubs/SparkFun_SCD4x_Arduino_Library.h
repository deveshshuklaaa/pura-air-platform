#pragma once
#include "legacy_io.h"
// Deterministic host stand-in, not a validation of SparkFun/SCD40 behavior.
class SCD4x {
 public:
  bool begin() { return true; }
  void startPeriodicMeasurement() {}
  bool readMeasurement() { const bool ready=legacy_io::scdFresh; legacy_io::scdFresh=false; return ready; }
  float getCO2() const { return legacy_io::co2; }
  float getTemperature() const { return legacy_io::temperature; }
  float getHumidity() const { return legacy_io::humidity; }
};
