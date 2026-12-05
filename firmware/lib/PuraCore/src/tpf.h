#pragma once
// Threshold-proximity forecasting (TPF), Phase P1 - edge implementation.
//
// Portable C++17: no Arduino, no heap, no exceptions, no I/O. Fixed-size ring buffers; evaluate()
// works in member scratch storage. The algorithm, its constants and its operation order mirror
// backend/tpf.js (the reference); both must reproduce firmware/test/fixtures/tpf_vectors.json.
// See backend/tpf.js for the step-by-step definition.
#include <cstddef>
#include <cstdint>

namespace pura {
namespace tpf {

enum class Parameter : uint8_t { Pm25, Pm10, Co2, Mq135 };
enum class Status : uint8_t { Clear, Approaching, Exceeded, InsufficientData };
enum class Source : uint8_t { Server, Edge };

const char* parameterName(Parameter p);
const char* statusName(Status s);

constexpr size_t kMaxWindowSamples = 128;  // JS: MAX_WINDOW_SAMPLES
constexpr size_t kBaselineCapacity = 288;  // JS: MQ135_BASELINE_CAPACITY (24 h at 5 min)

// Sample flags supplied by the caller (for example, the mist controller marks PM samples taken
// while mist was airborne). Flagged samples are ignored.
constexpr uint8_t kFlagInvalid = 1;
constexpr uint8_t kFlagMistContaminated = 2;

// Defaults equal backend/tpf.js DEFAULTS (checked by the shared vectors).
struct Config {
  double alpha = 0.3;
  int64_t windowMs = 300000;
  uint32_t minSamples = 20;
  double minSpanFraction = 0.6;
  int64_t horizonMs = 600000;
  double minConfidence = 0.5;
  int64_t maxSampleAgeMs = 60000;
  uint32_t triggerCount = 3;
  double releaseMarginFraction = 0.1;
  int64_t releaseHoldMs = 300000;
  int64_t mq135BaselineWindowMs = 86400000;
  int64_t mq135BaselineMinSpanMs = 3600000;
  int64_t mq135BaselineIntervalMs = 300000;
  double mq135WarnRatio = 1.5;
  double mq135ActionRatio = 2.0;
  // Same constraints as resolveConfig() in tpf.js.
  bool valid() const;
};

struct Thresholds {
  double warn = 0;
  double action = 0;
};

// One evaluation. has* = false corresponds to null in the JS output.
struct Output {
  Parameter parameter = Parameter::Pm25;
  bool hasCurrent = false;
  double current = 0;
  bool hasThresholds = false;
  double thresholdWarn = 0, thresholdAction = 0;
  bool hasSlope = false;
  double slopePerMin = 0;
  bool hasEta = false;
  double etaS = 0;
  Status status = Status::InsufficientData;
  double confidence = 0;
  bool experimental = false;
  double windowS = 0;  // windowMs / 1000, as in JS
  uint32_t samplesUsed = 0;
  int64_t computedAt = 0;
  Source source = Source::Edge;
};

struct Sample {
  int64_t t = 0;
  double v = 0;
};

// Fixed-capacity ring buffer; when full, push() overwrites the oldest item.
template <typename T, size_t N>
class RingBuffer {
 public:
  void push(const T& item) {
    items_[(head_ + size_) % N] = item;
    if (size_ < N) ++size_;
    else head_ = (head_ + 1) % N;
  }
  size_t size() const { return size_; }
  static constexpr size_t capacity() { return N; }
  const T& at(size_t i) const { return items_[(head_ + i) % N]; }  // 0 = oldest
  const T& back() const { return at(size_ - 1); }
  void clear() { head_ = size_ = 0; }

 private:
  T items_[N]{};
  size_t head_ = 0, size_ = 0;
};

// pm25 / pm10 / co2 (and the short-window part of mq135).
class Series {
 public:
  explicit Series(Parameter parameter, const Config& config = Config()) : parameter_(parameter), config_(config) {}
  // Returns false when the sample is ignored (non-finite, flagged, or not after the last accepted t).
  bool push(int64_t t, double value, uint8_t flags = 0);
  // `thresholds` may be null (unknown). Requires now >= the newest pushed t.
  Output evaluate(int64_t now, const Thresholds* thresholds);
  const Config& config() const { return config_; }
  size_t stored() const { return window_.size(); }

 protected:
  Parameter parameter_;
  Config config_;
  RingBuffer<Sample, kMaxWindowSamples> window_;
  double smoothed_[kMaxWindowSamples]{};  // scratch: smoothed history, no stack/heap use in evaluate()
  bool hasLast_ = false;
  int64_t lastT_ = 0;
};

// MQ135 raw ADC counts: thresholds come from a rolling 24 h median baseline; always experimental.
class Mq135Series : public Series {
 public:
  explicit Mq135Series(const Config& config = Config()) : Series(Parameter::Mq135, config) {}
  bool push(int64_t t, double value, uint8_t flags = 0);
  Output evaluate(int64_t now);
  // Writes the baseline (raw counts) and returns true when it is established.
  bool baseline(int64_t now, double* out);

 private:
  RingBuffer<Sample, kBaselineCapacity> baseline_;
  double sorted_[kBaselineCapacity]{};
};

// Hysteresis helper (tpf.js stepHysteresis). Trigger after triggerCount consecutive
// APPROACHING/EXCEEDED; release after current < action - margin and slope <= 0 held releaseHoldMs.
struct Hysteresis {
  bool active = false;
  uint32_t consecutive = 0;
  bool releasing = false;
  int64_t releaseSinceMs = 0;
  void step(const Output& output, const Config& config);
};

}  // namespace tpf
}  // namespace pura
