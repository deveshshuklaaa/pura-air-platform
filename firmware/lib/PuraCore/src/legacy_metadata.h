#pragma once
#include "pura_core.h"
#include <cmath>

namespace pura {
enum class AcquisitionState { Startup, Fresh, Cached, Invalid };

// Acquisition-owner only. Polling never renews a success timestamp. This is a
// value/metadata handoff, not another parser, calibration, clock or event mapper.
class LegacyMetadata {
 public:
  void beginCycle() {
    cache(pmState); cache(scdState); cache(mqState);
  }
  void pmSuccess(uint16_t pm1, uint16_t pm25, uint16_t pm10, uint64_t now) {
    sample_.pm = {pm1, pm25, pm10, now, true};
    pmState = AcquisitionState::Fresh;
  }
  void pmInvalid() { sample_.pm.valid = false; pmState = AcquisitionState::Invalid; }
  void scdSuccess(double co2, double temperature, double humidity, uint64_t now) {
    const bool numeric = std::isfinite(co2) && std::isfinite(temperature) && std::isfinite(humidity);
    if (!numeric || co2 < 1 || co2 > 50000 || temperature < -40 || temperature > 85 || humidity < 0 || humidity > 100) {
      sample_.scd.valid = false; scdState = AcquisitionState::Invalid;
      return; // An invalid read never renews the last-success timestamp.
    }
    sample_.scd = {co2, temperature, humidity, now, true};
    scdState = AcquisitionState::Fresh;
  }
  void mqSuccess(int raw, uint64_t now) {
    // Valid ADC code only, not electrical safety, warm-up or gas calibration.
    if (raw < 0 || raw > 4095) {
      sample_.mqAvailable = false; mqState = AcquisitionState::Invalid;
      return;
    }
    sample_.mqRaw = raw; sample_.mqSampled = now; sample_.mqAvailable = true;
    mqState = AcquisitionState::Fresh;
  }
  const SensorSnapshot& snapshot() const { return sample_; }
  AcquisitionState pmState = AcquisitionState::Startup;
  AcquisitionState scdState = AcquisitionState::Startup;
  AcquisitionState mqState = AcquisitionState::Startup;
 private:
  SensorSnapshot sample_;
  static void cache(AcquisitionState& state) {
    if (state == AcquisitionState::Fresh) state = AcquisitionState::Cached;
  }
};
}
