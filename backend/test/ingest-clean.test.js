'use strict';
// P1b cleaning (ingest-clean.js). Synthetic RTDB events; expectations worked by hand inline.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanSamples, toTpfSamples, RANGES } = require('../ingest-clean');
const tpf = require('../tpf');

const T0 = Date.UTC(2026, 11, 2, 12);
const S = 1000;
// One observed RTDB read: sensors + state as written by ESP1 (contract §1).
const ev = (sec, counter, values = {}, state = {}) => ({
  received_at_ms: T0 + sec * S,
  sensors: { counter, timestamp: 999999, pm1: 5, pm25: 12, pm10: 20, co2: 650.0, temperature: 26.5, humidity: 45.0, mq135_raw: 1800, ...values },
  state: { mist: false, mode: 'SMART', last_updated: 999999, ...state },
});

test('reboot zeros are not clean air: PM 0 within 40 s, SCD 0.0 until first non-zero', () => {
  const zeros = { pm1: 0, pm25: 0, pm10: 0, co2: 0.0, temperature: 0.0, humidity: 0.0 };
  const { samples, stats } = cleanSamples([
    ev(0, 100), ev(5, 101),
    ev(10, 1, zeros), // counter drop: reboot at t = 10 s
    ev(15, 2, zeros),
    ev(50, 9, zeros), // 40 s after reboot: still warm-up (<= 40 s)
    ev(55, 10, zeros), // 45 s: PM 0 is a reading now; SCD still never non-zero -> null
    ev(60, 11, { ...zeros, co2: 610.5 }), // first non-zero co2
    ev(65, 12, zeros), // co2 0.0 after a non-zero is a reading (not warm-up)
  ]);
  assert.equal(stats.reboots, 1);
  const at = (sec) => samples.find((s) => s.t_ms === T0 + sec * S);
  assert.equal(at(5).pm25, 12); assert.equal(at(5).reboot_warmup, false);
  for (const sec of [10, 15, 50]) {
    const s = at(sec);
    assert.deepEqual([s.pm1, s.pm25, s.pm10, s.co2, s.temperature, s.humidity], [null, null, null, null, null, null], `t=${sec}`);
    assert.equal(s.reboot_warmup, true);
  }
  assert.equal(at(10).reboot, true);
  assert.deepEqual([at(55).pm25, at(55).co2, at(55).reboot_warmup], [0, null, false]);
  assert.equal(at(60).co2, 610.5);
  assert.equal(at(60).humidity, null); // humidity has not been non-zero yet
  assert.equal(at(65).co2, 0);
});

test('one sample per counter (first receipt wins); time is received_at_ms, never device time', () => {
  const { samples, stats } = cleanSamples([
    ev(10, 51, { pm25: 30 }),
    ev(0, 50), // out of order: sorted by receipt time
    ev(11, 51, { pm25: 99 }), // same upload seen again
    { received_at_ms: T0 + 12 * S, state: { mist: false } }, // no sensors.counter
    { sensors: { counter: 52 } }, // no receipt time
  ]);
  assert.deepEqual(samples.map((s) => [s.t_ms - T0, s.counter, s.pm25]), [[0, 50, 12], [10000, 51, 30]]);
  assert.equal(stats.duplicate_counter, 1);
  assert.equal(stats.dropped_no_counter, 1);
  assert.equal(stats.dropped_no_time, 1);
});

test('out-of-contract values become null, never clamped or zero-filled', () => {
  const { samples, stats } = cleanSamples([
    ev(0, 50, { pm25: 1001, pm10: -1, pm1: 12.5, co2: '650', temperature: 61, humidity: 100.5, mq135_raw: 4096 }),
    ev(5, 51, { pm25: 1000, pm10: 0, co2: 40000, temperature: -10, humidity: 0.5, mq135_raw: 0 }),
  ]);
  const [bad, edge] = samples;
  for (const f of ['pm1', 'pm25', 'pm10', 'co2', 'temperature', 'humidity', 'mq135_raw']) assert.equal(bad[f], null, f);
  assert.equal(stats.nulled_range, 7);
  assert.deepEqual([edge.pm25, edge.pm10, edge.co2, edge.temperature, edge.humidity, edge.mq135_raw], [1000, 0, 40000, -10, 0.5, 0]);
  assert.deepEqual(Object.keys(RANGES).sort(), ['co2', 'humidity', 'mq135_raw', 'pm1', 'pm10', 'pm25', 'temperature']);
});

test('state values are used only when sensors lacks the field', () => {
  const e = ev(0, 50);
  delete e.sensors.pm25; e.state.pm25 = 17;
  assert.equal(cleanSamples([e]).samples[0].pm25, 17);
});

test('mist flags: mist_active only for state.mist === true; contaminated until settle_s after OFF', () => {
  const events = [];
  for (let sec = 0; sec <= 200; sec += 5) events.push(ev(sec, 100 + sec / 5, {}, { mist: sec >= 10 && sec <= 25 }));
  events.push(ev(205, 200, {}, { mist: 1 })); // not a boolean true
  const { samples } = cleanSamples(events, { settle_s: 120 });
  const at = (sec) => samples.find((s) => s.t_ms === T0 + sec * S);
  assert.deepEqual([at(5).mist_active, at(5).pm_contaminated], [false, false]);
  assert.deepEqual([at(10).mist_active, at(25).mist_active], [true, true]);
  // Mist OFF first observed at 30 s -> contaminated through 30 + 120 = 150 s inclusive.
  assert.deepEqual([at(30).mist_active, at(30).pm_contaminated], [false, true]);
  assert.equal(at(150).pm_contaminated, true);
  assert.equal(at(155).pm_contaminated, false);
  assert.deepEqual([at(205).mist_active, at(205).pm_contaminated], [false, false]);
});

test('recording that starts right after boot: first counter <= 8 is a back-dated reboot', () => {
  // counter 3 at 100 s -> reboot at 100 - (3 - 1) * 5 = 90 s; warm-up through 130 s.
  const { samples, stats } = cleanSamples([ev(100, 3, { pm25: 0 }), ev(130, 9, { pm25: 0 }), ev(135, 10, { pm25: 0 })]);
  assert.equal(stats.reboots, 1);
  assert.deepEqual(samples.map((s) => [s.pm25, s.reboot_warmup]), [[null, true], [null, true], [0, false]]);
  assert.equal(cleanSamples([ev(100, 9, { pm25: 0 })]).samples[0].pm25, 0); // counter 9: no reboot assumed
});

test('tpf.js excludes pm_contaminated / reboot_warmup PM samples; non-PM unaffected', () => {
  // 40 samples (10 s): PM 10, except samples 20..34 (mist + settle) read 250 and are flagged.
  const events = Array.from({ length: 40 }, (_, k) => ev(k * 10, 100 + k, { pm25: k >= 20 && k <= 34 ? 250 : 10 }));
  const { samples } = cleanSamples(events);
  samples.forEach((s, k) => { s.pm_contaminated = k >= 20 && k <= 34; });
  const now = T0 + 390 * S;
  const th = { warn: 25, action: 35 };
  const flagged = tpf.evaluateParameter({ parameter: 'pm25', samples: toTpfSamples(samples, 'pm25'), now, thresholds: th });
  // Window (now - 300 s, now] holds samples 10..39 = 30; 15 flagged -> 15 used (< 20): insufficient, not EXCEEDED.
  assert.equal(flagged.samples_used, 15);
  assert.equal(flagged.status, 'INSUFFICIENT_DATA');
  const raw = tpf.evaluateParameter({
    parameter: 'pm25', now, thresholds: th,
    samples: toTpfSamples(samples, 'pm25').map(({ pm_contaminated, reboot_warmup, ...rest }) => rest),
  });
  assert.equal(raw.samples_used, 30);
  assert.equal(raw.status, 'EXCEEDED'); // the control: mist-inflated PM would have triggered
  // CO2 ignores the PM flags.
  const co2 = tpf.evaluateParameter({ parameter: 'co2', samples: toTpfSamples(samples, 'co2'), now, thresholds: { warn: 1000, action: 1400 } });
  assert.equal(co2.samples_used, 30);
});

test('same upload seen twice: values keep the first receipt; state-derived fields take the newest state', () => {
  // ESP1 writes sensors, then state, for one upload (contract §1): the reader sees counter 50 twice.
  const first = { received_at_ms: T0, sensors: { counter: 50, pm25: 12 }, state: null };
  const second = { received_at_ms: T0 + 200, sensors: { counter: 50, pm25: 99 }, state: { mist: true, fan: true, mode: 'POWER' } };
  const { samples, stats } = cleanSamples([first, second]);
  assert.equal(samples.length, 1);
  assert.equal(stats.duplicate_counter, 1);
  assert.equal(samples[0].t_ms, T0);
  assert.equal(samples[0].pm25, 12);
  assert.deepEqual([samples[0].mist_active, samples[0].pm_contaminated, samples[0].device_fan, samples[0].device_mist, samples[0].device_mode],
    [true, true, true, true, 'POWER']);
  // Without a state at all the beliefs are unknown (null), never false.
  const bare = cleanSamples([first]).samples[0];
  assert.deepEqual([bare.device_fan, bare.device_mist, bare.device_mode, bare.mist_active], [null, null, null, false]);
});
