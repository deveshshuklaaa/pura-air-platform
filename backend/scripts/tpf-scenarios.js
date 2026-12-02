'use strict';
// Synthetic TPF scenarios (Phase P1). Deterministic: a seeded Park-Miller generator, no clock.
// Every series here is invented test data. Nothing in it is a measurement from the real unit.
const MIN = 60000;
const T0 = Date.UTC(2026, 0, 1); // arbitrary epoch origin

function prng(seed) {
  let state = seed % 2147483647;
  if (state <= 0) state += 2147483646;
  return () => { state = (state * 16807) % 2147483647; return (state - 1) / 2147483646; };
}

const round2 = (x) => Math.round(x * 100) / 100;

// Builds samples {t_ms, value, mist_contaminated?, invalid?} plus the noise-free truth per sample.
//   truth(m): noise-free value at minute m from the start
//   noise:    uniform amplitude (value +/- noise)
//   steps:    [{ fromMin, stepMs }] sampling period changes (sorted); default 10 s throughout
//   gaps:     [[fromMin, toMin)] with no samples (sensor dropout)
//   mutate(i, m, value, rand): optional; returns {value, flag} to inject outliers / mist / invalid
function makeSeries({ seed = 1, durationMin, truth, noise = 0, steps = [{ fromMin: 0, stepMs: 10000 }], gaps = [], mutate = null, t0 = T0 }) {
  const rand = prng(seed);
  const samples = [];
  const truths = [];
  let t = 0;
  let i = 0;
  while (t <= durationMin * MIN) {
    const m = t / MIN;
    const stepMs = steps.filter((s) => s.fromMin <= m).at(-1).stepMs;
    const inGap = gaps.some(([a, b]) => m >= a && m < b);
    const jitter = (rand() * 2 - 1) * noise; // consumed even in gaps so seeds stay aligned
    if (!inGap) {
      let value = round2(truth(m) + jitter);
      let flag = null;
      if (mutate) { const r = mutate(i, m, value, rand); if (r) { value = round2(r.value); flag = r.flag || null; } }
      const sample = { t_ms: t0 + t, value };
      if (flag === 'mist') sample.mist_contaminated = true;
      if (flag === 'invalid') sample.invalid = true;
      samples.push(sample);
      truths.push({ t_ms: t0 + t, value: truth(m) });
      i += 1;
    }
    t += stepMs;
  }
  return { samples, truths };
}

const ramp = (start, fromMin, ratePerMin, cap) => (m) => (m < fromMin ? start : Math.min(cap, start + (m - fromMin) * ratePerMin));

module.exports = { MIN, T0, prng, round2, makeSeries, ramp };
