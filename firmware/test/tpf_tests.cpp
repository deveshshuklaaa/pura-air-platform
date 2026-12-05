// Host tests for the edge TPF engine (lib/PuraCore/src/tpf.*). Run via scripts/test_tpf.py.
//   tpf_tests              self-checking unit tests
//   tpf_tests --defaults   print the built-in Config defaults (compared with the shared fixture)
//   tpf_tests --vectors F  replay the line-encoded shared vectors in F and print every evaluation
#include "tpf.h"

#include <algorithm>
#include <cmath>

#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <iostream>
#include <memory>
#include <new>
#include <sstream>
#include <stdexcept>
#include <string>

// Counts heap allocations so the tests can prove push()/evaluate() never allocate.
static size_t g_allocations = 0;
void* operator new(std::size_t size) {
  ++g_allocations;
  if (void* p = std::malloc(size ? size : 1)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

using namespace pura::tpf;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)
static int passed = 0;
static void test(const char* name, const std::function<void()>& run) {
  run();
  ++passed;
  std::cerr << "PASS " << name << '\n';
}
static constexpr int64_t T0 = 1767225600000LL;  // 2026-01-01T00:00:00Z
static bool near(double a, double b) { return std::abs(a - b) <= 1e-12 * std::max(1.0, std::max(std::abs(a), std::abs(b))); }

static void unitTests() {
  test("ring buffer keeps the newest N in order", [] {
    RingBuffer<int, 3> r;
    for (int i = 1; i <= 5; ++i) r.push(i);
    CHECK(r.size() == 3 && r.at(0) == 3 && r.at(2) == 5 && r.back() == 5);
  });
  test("default config is valid; invalid configs are rejected", [] {
    Config c;
    CHECK(c.valid());
    c.alpha = 0;
    CHECK(!c.valid());
    c = Config();
    c.minSamples = 129;
    CHECK(!c.valid());
    c = Config();
    c.mq135BaselineWindowMs += 1;
    CHECK(!c.valid());
  });
  test("flagged, non-finite and out-of-order samples are ignored", [] {
    Series s(Parameter::Pm25);
    CHECK(s.push(T0, 1));
    CHECK(!s.push(T0 + 1000, 99, kFlagInvalid));
    CHECK(!s.push(T0 + 2000, 99, kFlagMistContaminated));
    CHECK(!s.push(T0 + 3000, std::nan("")));
    CHECK(s.push(T0 + 3000, 2));
    CHECK(!s.push(T0 + 3000, 3));
    CHECK(!s.push(T0 + 2500, 4));
    CHECK(s.stored() == 2);
  });
  test("median of 3 removes a single outlier; EWMA (hand-derived)", [] {
    // values 1,100,2,3,4 with alpha .5 -> smoothed 2,2,2,2.5,2.75 (see tpf.test.js).
    Config c;
    c.alpha = 0.5;
    Series s(Parameter::Pm25, c);
    const double v[] = {1, 100, 2, 3, 4};
    for (int i = 0; i < 5; ++i) s.push(T0 + i * 10000, v[i]);
    const Output o = s.evaluate(T0 + 40000, nullptr);
    CHECK(o.hasCurrent && near(o.current, 2.75) && o.status == Status::InsufficientData && o.samplesUsed == 5);
  });
  test("perfect ramp: APPROACHING with eta = (action - current) / slope * 60", [] {
    Series s(Parameter::Pm25);
    for (int i = 0; i <= 30; ++i) s.push(T0 + i * 10000, 20 + 0.25 * i);
    const Thresholds th{25, 35};
    const Output o = s.evaluate(T0 + 300000, &th);
    CHECK(o.status == Status::Approaching && o.samplesUsed == 30 && o.hasSlope && o.hasEta);
    CHECK(o.slopePerMin > 1.3 && o.slopePerMin < 1.5);
    CHECK(near(o.etaS, ((35 - o.current) / o.slopePerMin) * 60));
    Config strict;
    strict.minConfidence = 0.99;  // low confidence never triggers
    Series t(Parameter::Pm25, strict);
    for (int i = 0; i <= 30; ++i) t.push(T0 + i * 10000, 20 + 0.25 * i);
    CHECK(t.evaluate(T0 + 300000, &th).status == Status::Clear);
  });
  test("stale newest sample and missing thresholds are INSUFFICIENT_DATA", [] {
    Series s(Parameter::Co2);
    for (int i = 0; i <= 30; ++i) s.push(T0 + i * 10000, 600);
    const Thresholds th{1000, 1400};
    CHECK(s.evaluate(T0 + 300000, &th).status == Status::Clear);
    CHECK(s.evaluate(T0 + 361000, &th).status == Status::InsufficientData);
    CHECK(s.evaluate(T0 + 300000, nullptr).status == Status::InsufficientData);
  });
  test("window is capped at 128 samples (ring capacity)", [] {
    Series s(Parameter::Pm25);
    for (int i = 0; i < 400; ++i) s.push(T0 + i * 1000, 10);
    const Thresholds th{25, 35};
    CHECK(s.evaluate(T0 + 399000, &th).samplesUsed == kMaxWindowSamples);
  });
  test("MQ135 baseline: 1 h needed, median of 5-minute samples, experimental", [] {
    Mq135Series m;
    for (int i = 0; i <= 60; ++i) m.push(T0 + i * 60000LL, 800 + i);
    double b = 0;
    CHECK(m.baseline(T0 + 60 * 60000LL, &b) && b == 830);
    const Output o = m.evaluate(T0 + 60 * 60000LL);
    CHECK(o.experimental && o.hasThresholds && o.thresholdAction == 1660 && o.thresholdWarn == 1245);
    Mq135Series shortRun;
    for (int i = 0; i < 59; ++i) shortRun.push(T0 + i * 60000LL, 900);
    const Output s = shortRun.evaluate(T0 + 58 * 60000LL);
    CHECK(s.experimental && !s.hasThresholds && s.status == Status::InsufficientData);
  });
  test("hysteresis: K consecutive to trigger, calm hold to release", [] {
    Config c;
    Hysteresis h;
    Output o;
    o.hasThresholds = true;
    o.thresholdAction = 35;
    o.hasCurrent = o.hasSlope = true;
    auto at = [&](Status s, double cur, double slope, double minute) {
      o.status = s;
      o.current = cur;
      o.slopePerMin = slope;
      o.computedAt = T0 + static_cast<int64_t>(minute * 60000);
      h.step(o, c);
    };
    at(Status::Approaching, 30, 1, 0);
    at(Status::Clear, 30, 1, 1);
    CHECK(!h.active && h.consecutive == 0);
    at(Status::Exceeded, 36, 1, 2);
    at(Status::Exceeded, 36, 1, 3);
    CHECK(!h.active);
    at(Status::Exceeded, 36, 1, 4);
    CHECK(h.active);
    at(Status::Clear, 20, -1, 5);
    o.hasSlope = false;
    at(Status::InsufficientData, 20, 0, 6);  // never releases on missing data
    CHECK(h.active && !h.releasing);
    o.hasSlope = true;
    at(Status::Clear, 20, 0, 10);
    at(Status::Clear, 20, 0, 14.99);
    CHECK(h.active);
    at(Status::Clear, 20, 0, 15);
    CHECK(!h.active && h.consecutive == 0);
  });
  test("push() and evaluate() never allocate", [] {
    static Series s(Parameter::Pm25);
    static Mq135Series m;
    const Thresholds th{25, 35};
    const size_t before = g_allocations;
    for (int i = 0; i < 4000; ++i) {
      s.push(T0 + i * 10000LL, 10 + (i % 7));
      m.push(T0 + i * 10000LL, 800 + (i % 9));
      if (i % 10 == 0) {
        (void)s.evaluate(T0 + i * 10000LL, &th);
        (void)m.evaluate(T0 + i * 10000LL);
      }
    }
    CHECK(g_allocations == before);
  });
}

// --- Shared vector replay ---

static void printNumber(bool has, double v) {
  if (has) std::cout << ' ' << v;
  else std::cout << " null";
}

static bool setConfig(Config& c, const std::string& key, const std::string& value) {
  const double d = std::strtod(value.c_str(), nullptr);
  const int64_t i = std::strtoll(value.c_str(), nullptr, 10);
  if (key == "alpha") c.alpha = d;
  else if (key == "window_ms") c.windowMs = i;
  else if (key == "min_samples") c.minSamples = static_cast<uint32_t>(i);
  else if (key == "min_span_fraction") c.minSpanFraction = d;
  else if (key == "horizon_ms") c.horizonMs = i;
  else if (key == "min_confidence") c.minConfidence = d;
  else if (key == "max_sample_age_ms") c.maxSampleAgeMs = i;
  else if (key == "trigger_count") c.triggerCount = static_cast<uint32_t>(i);
  else if (key == "release_margin_fraction") c.releaseMarginFraction = d;
  else if (key == "release_hold_ms") c.releaseHoldMs = i;
  else if (key == "mq135_baseline_window_ms") c.mq135BaselineWindowMs = i;
  else if (key == "mq135_baseline_min_span_ms") c.mq135BaselineMinSpanMs = i;
  else if (key == "mq135_baseline_interval_ms") c.mq135BaselineIntervalMs = i;
  else if (key == "mq135_warn_ratio") c.mq135WarnRatio = d;
  else if (key == "mq135_action_ratio") c.mq135ActionRatio = d;
  else return false;
  return true;
}

static void printDefaults() {
  const Config c;
  std::cout << "alpha " << c.alpha << "\nwindow_ms " << c.windowMs << "\nmin_samples " << c.minSamples
            << "\nmin_span_fraction " << c.minSpanFraction << "\nhorizon_ms " << c.horizonMs
            << "\nmin_confidence " << c.minConfidence << "\nmax_sample_age_ms " << c.maxSampleAgeMs
            << "\ntrigger_count " << c.triggerCount << "\nrelease_margin_fraction " << c.releaseMarginFraction
            << "\nrelease_hold_ms " << c.releaseHoldMs << "\nmq135_baseline_window_ms " << c.mq135BaselineWindowMs
            << "\nmq135_baseline_min_span_ms " << c.mq135BaselineMinSpanMs
            << "\nmq135_baseline_interval_ms " << c.mq135BaselineIntervalMs << "\nmq135_warn_ratio "
            << c.mq135WarnRatio << "\nmq135_action_ratio " << c.mq135ActionRatio << '\n';
}

struct Replay {
  std::string name;
  Parameter parameter = Parameter::Pm25;
  Config config;
  bool hasThresholds = false;
  Thresholds thresholds;
  std::unique_ptr<Series> series;
  std::unique_ptr<Mq135Series> mq;
  Hysteresis hysteresis;
  int index = 0;
};

static void replay(const char* path) {
  std::ifstream in(path);
  if (!in) throw std::runtime_error("cannot open vectors file");
  Replay r;
  bool started = false;
  auto start = [&] {
    if (!r.config.valid()) throw std::runtime_error("invalid config in vector " + r.name);
    if (r.parameter == Parameter::Mq135) r.mq.reset(new Mq135Series(r.config));
    else r.series.reset(new Series(r.parameter, r.config));
    started = true;
  };
  std::string line;
  while (std::getline(in, line)) {
    std::istringstream ss(line);
    std::string tag;
    ss >> tag;
    if (tag == "V") {
      std::string param;
      r = Replay();
      started = false;
      ss >> r.name >> param;
      r.parameter = param == "pm25" ? Parameter::Pm25 : param == "pm10" ? Parameter::Pm10
                    : param == "co2" ? Parameter::Co2 : Parameter::Mq135;
    } else if (tag == "K") {
      std::string key, value;
      ss >> key >> value;
      if (!setConfig(r.config, key, value)) throw std::runtime_error("unknown config key " + key);
    } else if (tag == "T") {
      ss >> r.thresholds.warn >> r.thresholds.action;
      r.hasThresholds = true;
    } else if (tag == "S") {
      if (!started) start();
      long long t;
      double v;
      int flags;
      ss >> t >> v >> flags;
      if (r.mq) r.mq->push(t, v, static_cast<uint8_t>(flags));
      else r.series->push(t, v, static_cast<uint8_t>(flags));
    } else if (tag == "E") {
      if (!started) start();
      long long now;
      ss >> now;
      const Output o = r.mq ? r.mq->evaluate(now) : r.series->evaluate(now, r.hasThresholds ? &r.thresholds : nullptr);
      r.hysteresis.step(o, r.config);
      std::cout << "R " << r.name << ' ' << r.index++ << ' ' << parameterName(o.parameter) << ' '
                << statusName(o.status);
      printNumber(o.hasCurrent, o.current);
      printNumber(o.hasThresholds, o.thresholdWarn);
      printNumber(o.hasThresholds, o.thresholdAction);
      printNumber(o.hasSlope, o.slopePerMin);
      printNumber(o.hasEta, o.etaS);
      std::cout << ' ' << o.confidence << ' ' << (o.experimental ? 1 : 0) << ' ' << o.windowS << ' '
                << o.samplesUsed << ' ' << o.computedAt << ' ' << (r.hysteresis.active ? 1 : 0) << ' '
                << r.hysteresis.consecutive;
      if (r.hysteresis.releasing) std::cout << ' ' << r.hysteresis.releaseSinceMs << '\n';
      else std::cout << " null\n";
    }
  }
}

int main(int argc, char** argv) {
  try {
    std::cout.precision(17);  // round-trip doubles
    if (argc > 1 && std::strcmp(argv[1], "--defaults") == 0) {
      printDefaults();
      return 0;
    }
    if (argc > 2 && std::strcmp(argv[1], "--vectors") == 0) {
      replay(argv[2]);
      return 0;
    }
    unitTests();
    std::cerr << passed << " TPF host tests passed\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "FAIL " << e.what() << '\n';
    return 1;
  }
}
