#include "acquisition_telemetry.h"
#include <cmath>
#include <utility>

namespace pura {
std::string BootEventIdentity::make(uint64_t sequence) const {
  return identifier(bootId_, 64) ? bootId_ + "-" + std::to_string(sequence) : "";
}
AcquisitionTelemetryAdapter::AcquisitionTelemetryAdapter(std::string deviceId,
    EventSource source, const MeasurementClock& clock, const EventIdentity& identity,
    EventSequence& sequence, Outbox& outbox)
    : deviceId_(std::move(deviceId)), source_(source), clock_(clock),
      identity_(identity), sequence_(sequence), outbox_(outbox) {}

bool AcquisitionTelemetryAdapter::admit(const SensorSnapshot& s, uint64_t now) {
  if (!s.pm.valid || !fresh(s.pm.sampled, now, 10000) ||
      (admittedPm_ && s.pm.sampled <= lastPm_) || outbox_.unauthorized() ||
      sequence_.current() >= kMaxSafeInteger) return false;
  Event event;
  if (!clock_.at(s.pm.sampled, now, event.timestamp) ||
      event.timestamp < 1735689600000ULL) return false; // Same minimum as Clock.
  event.deviceId = deviceId_;
  event.sequence = sequence_.current() + 1;
  event.eventId = identity_.make(event.sequence);
  event.source = source_;
  event.pm1 = s.pm.pm1; event.pm25 = s.pm.pm25; event.pm10 = s.pm.pm10;
  // Optional SCD channels share one successful measurement and are omitted as
  // a group if invalid/stale. Retained failed-read values never renew sampled.
  const auto inRange = [](double value, double low, double high) {
    return std::isfinite(value) && value >= low && value <= high;
  };
  event.scdAvailable = s.scd.valid && fresh(s.scd.sampled, now, 15000) &&
      inRange(s.scd.co2, 1, 50000) && inRange(s.scd.temperature, -40, 85) &&
      inRange(s.scd.humidity, 0, 100);
  if (event.scdAvailable) {
    event.co2 = s.scd.co2; event.temperature = s.scd.temperature;
    event.humidity = s.scd.humidity;
  }
  event.mqAvailable = s.mqAvailable && fresh(s.mqSampled, now, 2000) &&
      s.mqRaw >= 0 && s.mqRaw <= 4095;
  if (event.mqAvailable) event.mq135Raw = s.mqRaw;
  // Outbox serializes ONCE and owns retry bytes. No second event queue.
  if (!outbox_.enqueue(event)) return false;
  sequence_.admitted(); admittedPm_ = true; lastPm_ = s.pm.sampled;
  return true;
}
}
