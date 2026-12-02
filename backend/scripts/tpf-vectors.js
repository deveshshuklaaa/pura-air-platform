'use strict';
// Builds the shared TPF test vectors (firmware/test/fixtures/tpf_vectors.json).
//
//   node scripts/tpf-vectors.js            print the vectors to stdout
//   node scripts/tpf-vectors.js --write    regenerate the fixture file
//
// Inputs are synthetic (tpf-scenarios.js). Expected outputs come from the JS reference (tpf.js). The
// C++ edge implementation must reproduce them within the tolerance. The `expect` block of each
// vector is a hand-written behavioural requirement, checked independently of the exact numbers.
const fs = require('node:fs');
const path = require('node:path');
const tpf = require('../tpf');
const { MIN, T0, makeSeries, ramp } = require('./tpf-scenarios');

const FIXTURE = path.resolve(__dirname, '../../firmware/test/fixtures/tpf_vectors.json');
const PM25 = { warn: 25, action: 35 }; // PLACEHOLDER profile values (backend/config/tpf-profiles.json, home)
const CO2 = { warn: 1000, action: 1400 };
const FLAG = { valid: 0, invalid: 1, mist: 2 };

function vectorDefinitions() {
  return [
    {
      name: 'steady_clean_air',
      description: 'PM2.5 flat around 8 ug/m3 with small noise.',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      series: makeSeries({ seed: 11, durationMin: 15, truth: () => 8, noise: 0.8 }),
      expect: { never_trigger: true, final_status: 'CLEAR' },
    },
    {
      name: 'cooking_spike',
      description: 'PM2.5 at 8, then a fast rise of 12 ug/m3 per minute from minute 6 to 160.',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      series: makeSeries({ seed: 12, durationMin: 20, truth: ramp(8, 6, 12, 160), noise: 1 }),
      // A 12 ug/m3/min rise outruns smoothing + a 5-minute fit: APPROACHING comes before EXCEEDED but
      // not before the noise-free crossing (8.33 min). Lead time is measured in forecast-eval --tpf.
      expect: { approaching_before_exceeded: true, final_status: 'EXCEEDED' },
    },
    {
      name: 'slow_co2_rise',
      description: 'CO2 at 600 ppm, then +25 ppm per minute from minute 5 (occupancy).',
      parameter: 'co2', thresholds: CO2, evalEveryMin: 1,
      series: makeSeries({ seed: 13, durationMin: 45, truth: ramp(600, 5, 25, 1600), noise: 8 }),
      expect: { approaching_before_exceeded: true, active_before_truth_exceeds: true },
    },
    {
      name: 'noisy_flat',
      description: 'PM2.5 flat at 15 with +/-6 uniform noise; must stay CLEAR.',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      series: makeSeries({ seed: 14, durationMin: 20, truth: () => 15, noise: 6 }),
      expect: { never_trigger: true, statuses_subset: ['CLEAR', 'INSUFFICIENT_DATA'] },
    },
    {
      name: 'single_outlier',
      description: 'PM2.5 at 12 with one 400 ug/m3 sample at minute 10; must not trigger.',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      series: makeSeries({
        seed: 15, durationMin: 20, truth: () => 12, noise: 0.5,
        mutate: (i, m) => (m === 10 ? { value: 400 } : null),
      }),
      expect: { never_trigger: true, max_current_below: 20 },
    },
    {
      name: 'sensor_dropout',
      description: 'PM2.5 at 10; no samples from minute 6 to 11; resumes until minute 20.',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      series: makeSeries({ seed: 16, durationMin: 20, truth: () => 10, noise: 0.5, gaps: [[6, 11]] }),
      expect: { never_trigger: true, insufficient_between_min: [7.5, 14], final_status: 'CLEAR' },
    },
    {
      name: 'mist_contaminated',
      description: 'PM2.5 at 10; from minute 5 to 15, bursts of two consecutive samples in every eight read 250 and are flagged mist_contaminated.',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      // Two-sample bursts survive a median of 3, so only the flag keeps them out (see the control check).
      series: makeSeries({
        seed: 17, durationMin: 20, truth: () => 10, noise: 0.5,
        mutate: (i, m) => (m >= 5 && m < 15 && i % 8 < 2 ? { value: 250, flag: 'mist' } : null),
      }),
      expect: { never_trigger: true, max_current_below: 15, unflagged_would_trigger: true },
    },
    {
      name: 'above_action',
      description: 'PM2.5 already at 60 (above action 35) from the start.',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      series: makeSeries({ seed: 18, durationMin: 10, truth: () => 60, noise: 1 }),
      expect: { final_status: 'EXCEEDED', active_by_min: 6, no_approaching: true },
    },
    {
      name: 'falling_after_event',
      description: 'PM2.5 at 80 for 4 minutes, then exponential decay toward 10 (tau 3 min).',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      series: makeSeries({
        seed: 19, durationMin: 30, noise: 0.8,
        truth: (m) => (m < 4 ? 80 : 10 + 70 * Math.exp(-(m - 4) / 3)),
      }),
      expect: { active_at_some_point: true, released_by_end: true, release_after_calm_hold: true },
    },
    {
      name: 'mq135_no_baseline',
      description: 'MQ135 raw ADC around 900 for 20 minutes: under 1 h of data, so no baseline.',
      parameter: 'mq135', thresholds: null, evalEveryMin: 1,
      series: makeSeries({ seed: 20, durationMin: 20, truth: () => 900, noise: 10 }),
      expect: { all_insufficient: true, experimental: true, thresholds_null: true },
    },
    {
      name: 'mq135_with_baseline',
      description: 'MQ135 raw ~800 sampled every 60 s for 90 min (baseline), then every 10 s with +40 counts/min from minute 95.',
      parameter: 'mq135', thresholds: null, evalEveryMin: 1, evalFromMin: 85,
      series: makeSeries({
        seed: 21, durationMin: 130, truth: ramp(800, 95, 40, 2400), noise: 8,
        steps: [{ fromMin: 0, stepMs: 60000 }, { fromMin: 85, stepMs: 10000 }],
      }),
      expect: { experimental: true, approaching_before_exceeded: true, final_status: 'EXCEEDED' },
    },
    {
      name: 'custom_config_cooking',
      description: 'Cooking spike with every tunable changed (proves config plumbing in both implementations).',
      parameter: 'pm25', thresholds: PM25, evalEveryMin: 0.5,
      config: {
        alpha: 0.5, window_ms: 4 * MIN, min_samples: 15, min_span_fraction: 0.5, horizon_ms: 8 * MIN,
        min_confidence: 0.4, max_sample_age_ms: 45000, trigger_count: 2, release_margin_fraction: 0.2,
        release_hold_ms: 3 * MIN,
      },
      series: makeSeries({ seed: 22, durationMin: 20, truth: ramp(8, 6, 12, 160), noise: 1 }),
      expect: { approaching_before_exceeded: true },
    },
  ];
}

function runVector(def) {
  const config = def.config || {};
  const { samples } = def.series;
  const evaluations = [];
  let hyst = tpf.initialHysteresis();
  const from = (def.evalFromMin || 0) * MIN;
  const end = samples.at(-1).t_ms - T0;
  for (let dt = from; dt <= end; dt += def.evalEveryMin * MIN) {
    const now = T0 + dt;
    const output = tpf.evaluateParameter({
      parameter: def.parameter, samples, now, thresholds: def.thresholds, config, source: 'edge',
    });
    hyst = tpf.stepHysteresis(hyst, output, config);
    const { source, ...rest } = output; // source differs by implementation by design
    evaluations.push({ now, output: rest, hysteresis: { ...hyst } });
  }
  return evaluations;
}

function encodeSample(s) {
  const flag = s.invalid ? FLAG.invalid : s.mist_contaminated ? FLAG.mist : FLAG.valid;
  return [s.t_ms, s.value, flag];
}

function buildVectors() {
  return {
    schema: 'pura-tpf-vectors-v1',
    note: 'SYNTHETIC test data only. Expected outputs are produced by backend/tpf.js (reference); '
      + 'firmware/lib/PuraCore/src/tpf.cpp must match them. Not evidence of real-world performance.',
    generated_by: 'backend/scripts/tpf-vectors.js',
    tolerance: 1e-6,
    tolerance_rule: '|a - b| <= tolerance * max(1, |a|, |b|) for numbers; exact match for everything else',
    sample_encoding: '[t_ms, value, flag] with flag 0 = valid, 1 = invalid, 2 = mist_contaminated',
    defaults: tpf.DEFAULTS,
    vectors: vectorDefinitions().map((def) => ({
      name: def.name,
      description: def.description,
      parameter: def.parameter,
      config: def.config || {},
      thresholds: def.thresholds,
      expect: def.expect,
      samples: def.series.samples.map(encodeSample),
      truth_crossing_ms: truthCrossing(def),
      evaluations: runVector(def),
    })),
  };
}

// First time the noise-free signal reaches the action threshold (null when it never does or unknown).
function truthCrossing(def) {
  if (!def.thresholds) return null;
  const hit = def.series.truths.find((p) => p.value >= def.thresholds.action);
  return hit ? hit.t_ms : null;
}

function decodeSamples(encoded) {
  return encoded.map(([t, v, f]) => ({
    t_ms: t, value: v, ...(f === FLAG.invalid ? { invalid: true } : {}), ...(f === FLAG.mist ? { mist_contaminated: true } : {}),
  }));
}

// Readable but compact: one line per sample and per evaluation.
function formatVectors(doc) {
  const { vectors, ...head } = doc;
  const body = vectors.map((v) => {
    const { samples, evaluations, ...meta } = v;
    const metaText = JSON.stringify(meta, null, 1).slice(0, -2).replace(/\n/g, '\n  ');
    return `  ${metaText},\n   "samples": [\n${samples.map((s) => `    ${JSON.stringify(s)}`).join(',\n')}\n   ],\n`
      + `   "evaluations": [\n${evaluations.map((e) => `    ${JSON.stringify(e)}`).join(',\n')}\n   ]\n  }`;
  }).join(',\n');
  const headText = JSON.stringify(head, null, 1).slice(0, -2);
  return `${headText},\n "vectors": [\n${body}\n ]\n}\n`;
}

function main(argv = process.argv.slice(2)) {
  const text = formatVectors(buildVectors());
  if (argv.includes('--write')) {
    fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
    fs.writeFileSync(FIXTURE, text);
    console.log(`Wrote ${FIXTURE}`);
  } else {
    process.stdout.write(text);
  }
  return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { FIXTURE, FLAG, buildVectors, vectorDefinitions, runVector, decodeSamples };
