#pragma once
#include "pura_core.h"
#include <utility>

namespace pura {
// Snapshot times are 64-bit monotonic SUCCESS times. Only the acquisition owner
// may renew them, in its successful frame/read branches, never on a poll/failure.
// SensorSnapshot deliberately has no legacy Firebase timestamp/counter fields.
class MeasurementClock {
 public:
  virtual ~MeasurementClock() = default;
  virtual bool at(uint64_t sampled, uint64_t now, uint64_t& unixMs) const = 0;
};
class AnchoredMeasurementClock : public MeasurementClock {
 public:
  explicit AnchoredMeasurementClock(const Clock& clock) : clock_(clock) {}
  bool at(uint64_t sampled, uint64_t now, uint64_t& unixMs) const override {
    return clock_.at(sampled, now, unixMs);
  }
 private:
  const Clock& clock_;
};
class EventIdentity {
 public:
  virtual ~EventIdentity() = default;
  virtual std::string make(uint64_t sequence) const = 0;
};
// The caller supplies one entropy-backed boot identity, not a timestamp or MAC.
// Production NetworkWorker already obtains 128 bits via esp_fill_random after
// Wi-Fi initialization. This portable class never initializes radio/ADC/GPIO.
class BootEventIdentity : public EventIdentity {
 public:
  explicit BootEventIdentity(std::string bootId) : bootId_(std::move(bootId)) {}
  std::string make(uint64_t sequence) const override;
 private:
  std::string bootId_;
};
class EventSequence {
 public:
  virtual ~EventSequence() = default;
  virtual uint64_t current() const = 0;
  // Single network-owner only; called exactly once AFTER successful enqueue.
  virtual void admitted() = 0;
};
class EventCounter : public EventSequence {
 public:
  uint64_t current() const override { return current_; }
  void admitted() override { ++current_; }
 private:
  uint64_t current_ = 0;
};

// Software integration boundary, NOT a driver or a live Firebase listener.
// The caller owns cadence, local operation, clock and the existing single Outbox.
class AcquisitionTelemetryAdapter {
 public:
  AcquisitionTelemetryAdapter(std::string deviceId, EventSource source,
      const MeasurementClock& clock, const EventIdentity& identity,
      EventSequence& sequence, Outbox& outbox);
  bool admit(const SensorSnapshot& snapshot, uint64_t now);
 private:
  std::string deviceId_;
  EventSource source_;
  const MeasurementClock& clock_;
  const EventIdentity& identity_;
  EventSequence& sequence_;
  Outbox& outbox_;
  bool admittedPm_ = false;
  uint64_t lastPm_ = 0;
};
}
