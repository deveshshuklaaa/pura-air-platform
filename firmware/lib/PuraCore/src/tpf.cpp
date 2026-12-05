#include "tpf.h"

#include <cmath>

namespace pura {
namespace tpf {
namespace {

constexpr double kMinuteMs = 60000.0;

double median3(double a, double b, double c) {
  const double lo = a < b ? a : b;
  const double hi = a < b ? b : a;
  const double m = hi < c ? hi : c;
  return lo > m ? lo : m;
}

bool finite(double x) { return std::isfinite(x); }

}  // namespace

const char* parameterName(Parameter p) {
  switch (p) {
    case Parameter::Pm25: return "pm25";
    case Parameter::Pm10: return "pm10";
    case Parameter::Co2: return "co2";
    case Parameter::Mq135: return "mq135";
  }
  return "?";
}

const char* statusName(Status s) {
  switch (s) {
    case Status::Clear: return "CLEAR";
    case Status::Approaching: return "APPROACHING";
    case Status::Exceeded: return "EXCEEDED";
    case Status::InsufficientData: return "INSUFFICIENT_DATA";
  }
  return "?";
}

bool Config::valid() const {
  if (!finite(alpha) || !finite(minSpanFraction) || !finite(minConfidence) || !finite(releaseMarginFraction) ||
      !finite(mq135WarnRatio) || !finite(mq135ActionRatio))
    return false;
  if (!(alpha > 0 && alpha <= 1)) return false;
  if (!(windowMs > 0 && minSamples >= 2 && triggerCount >= 1)) return false;
  if (minSamples > kMaxWindowSamples) return false;
  if (mq135BaselineWindowMs > static_cast<int64_t>(kBaselineCapacity) * mq135BaselineIntervalMs) return false;
  return true;
}

bool Series::push(int64_t t, double value, uint8_t flags) {
  if (!finite(value)) return false;
  if (flags & (kFlagInvalid | kFlagMistContaminated)) return false;
  if (hasLast_ && t <= lastT_) return false;
  window_.push(Sample{t, value});
  hasLast_ = true;
  lastT_ = t;
  return true;
}

Output Series::evaluate(int64_t now, const Thresholds* thresholds) {
  const Config& cfg = config_;
  Output out;
  out.parameter = parameter_;
  out.experimental = parameter_ == Parameter::Mq135;
  out.windowS = static_cast<double>(cfg.windowMs) / 1000.0;
  out.computedAt = now;
  out.source = Source::Edge;
  if (thresholds) {
    out.hasThresholds = true;
    out.thresholdWarn = thresholds->warn;
    out.thresholdAction = thresholds->action;
  }

  // History: ring entries [0, last) (t <= now). Window: entries of the history in (now - windowMs, now].
  size_t last = window_.size();
  while (last > 0 && window_.at(last - 1).t > now) --last;
  size_t first = 0;
  while (first < last && !(window_.at(first).t > now - cfg.windowMs)) ++first;
  const size_t n = last - first;
  out.samplesUsed = static_cast<uint32_t>(n);

  // Smooth the whole history causally (warm EWMA): trailing median of 3, first two reuse the
  // first full triple, then EWMA.
  double s = 0;
  for (size_t i = 0; i < last; ++i) {
    double m;
    if (last < 3) {
      m = window_.at(i).v;
    } else {
      const size_t j = i < 2 ? 2 : i;
      m = median3(window_.at(j - 2).v, window_.at(j - 1).v, window_.at(j).v);
    }
    s = i == 0 ? m : cfg.alpha * m + (1 - cfg.alpha) * s;
    smoothed_[i] = s;
  }
  if (n == 0) return out;
  out.hasCurrent = true;
  out.current = smoothed_[last - 1];

  if (n < cfg.minSamples || !thresholds) return out;
  const int64_t tFirst = window_.at(first).t;
  const int64_t tLast = window_.at(first + n - 1).t;
  if (static_cast<double>(tLast - tFirst) < cfg.minSpanFraction * static_cast<double>(cfg.windowMs)) return out;
  if (now - tLast > cfg.maxSampleAgeMs) return out;

  // Least squares, two passes, x in minutes relative to the newest sample.
  double sumX = 0, sumY = 0;
  for (size_t i = 0; i < n; ++i) {
    sumX += static_cast<double>(window_.at(first + i).t - tLast) / kMinuteMs;
    sumY += smoothed_[first + i];
  }
  const double xBar = sumX / static_cast<double>(n);
  const double yBar = sumY / static_cast<double>(n);
  double sxx = 0, sxy = 0, syy = 0;
  for (size_t i = 0; i < n; ++i) {
    const double dx = static_cast<double>(window_.at(first + i).t - tLast) / kMinuteMs - xBar;
    const double dy = smoothed_[first + i] - yBar;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx == 0) return out;
  const double slope = sxy / sxx;
  double r2 = syy == 0 ? 1 : (sxy * sxy) / (sxx * syy);
  if (r2 > 1) r2 = 1;
  if (r2 < 0) r2 = 0;

  const double current = out.current;
  const double fill = static_cast<double>(n) / (2.0 * static_cast<double>(cfg.minSamples));
  out.hasSlope = true;
  out.slopePerMin = slope;
  out.confidence = r2 * (fill < 1 ? fill : 1);
  if (current >= thresholds->action) {
    out.status = Status::Exceeded;
  } else if (slope > 0) {
    out.hasEta = true;
    out.etaS = ((thresholds->action - current) / slope) * 60;
    out.status = out.etaS <= static_cast<double>(cfg.horizonMs) / 1000.0 && out.confidence >= cfg.minConfidence
                     ? Status::Approaching
                     : Status::Clear;
  } else {
    out.status = Status::Clear;
  }
  return out;
}

bool Mq135Series::push(int64_t t, double value, uint8_t flags) {
  if (!Series::push(t, value, flags)) return false;
  if (baseline_.size() == 0 || t - baseline_.back().t >= config_.mq135BaselineIntervalMs)
    baseline_.push(Sample{t, value});
  return true;
}

bool Mq135Series::baseline(int64_t now, double* out) {
  size_t first = 0;
  const size_t stored = baseline_.size();
  while (first < stored && !(baseline_.at(first).t > now - config_.mq135BaselineWindowMs)) ++first;
  size_t last = stored;
  while (last > first && baseline_.at(last - 1).t > now) --last;
  const size_t n = last - first;
  if (n == 0) return false;
  if (baseline_.at(last - 1).t - baseline_.at(first).t < config_.mq135BaselineMinSpanMs) return false;
  // Insertion sort into member scratch (n <= 288, called once per evaluation).
  for (size_t i = 0; i < n; ++i) {
    const double v = baseline_.at(first + i).v;
    size_t k = i;
    while (k > 0 && sorted_[k - 1] > v) {
      sorted_[k] = sorted_[k - 1];
      --k;
    }
    sorted_[k] = v;
  }
  const size_t mid = n / 2;
  *out = n % 2 == 1 ? sorted_[mid] : (sorted_[mid - 1] + sorted_[mid]) / 2;
  return true;
}

Output Mq135Series::evaluate(int64_t now) {
  double base = 0;
  if (!baseline(now, &base)) return Series::evaluate(now, nullptr);
  Thresholds th;
  th.warn = base * config_.mq135WarnRatio;
  th.action = base * config_.mq135ActionRatio;
  return Series::evaluate(now, &th);
}

void Hysteresis::step(const Output& o, const Config& cfg) {
  const bool triggering = o.status == Status::Approaching || o.status == Status::Exceeded;
  if (!active) {
    consecutive = triggering ? consecutive + 1 : 0;
    if (consecutive >= cfg.triggerCount) {
      active = true;
      releasing = false;
    }
    return;
  }
  const bool calm = o.hasCurrent && o.hasSlope && o.hasThresholds &&
                    o.current < o.thresholdAction - cfg.releaseMarginFraction * o.thresholdAction &&
                    o.slopePerMin <= 0;
  if (!calm) {
    releasing = false;
    return;
  }
  if (!releasing) {
    releasing = true;
    releaseSinceMs = o.computedAt;
  }
  if (o.computedAt - releaseSinceMs >= cfg.releaseHoldMs) {
    active = false;
    consecutive = 0;
    releasing = false;
  }
}

}  // namespace tpf
}  // namespace pura
