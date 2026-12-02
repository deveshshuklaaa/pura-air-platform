'use strict';
// P1b decision policy (decision.js). TPF outputs are built by hand so each rule is exercised exactly;
// the last tests run the real pipeline (cleanSamples -> tpf -> decide). All data is synthetic.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { decide, initialPolicyState, resolveDecisionConfig, DEFAULTS } = require('../decision');
const { cleanSamples, toTpfSamples } = require('../ingest-clean');
const tpf = require('../tpf');

const T0 = Date.UTC(2026, 11, 2, 12);
const S = 1000;
const PM = { warn: 25, action: 35 };
// A TPF output with only the fields decide() reads.
const out = (parameter, status, { current = 10, slope = 0, action = 35, eta = null } = {}) => ({
  parameter, status, current, slope_per_min: slope, threshold_action: action, eta_s: eta,
});
const clearPm = () => ({ pm25: out('pm25', 'CLEAR'), pm10: out('pm10', 'CLEAR', { action: 100 }) });
const humid = (sec, rh) => ({ t_ms: T0 + sec * S, humidity: rh });

// Runs decide() over [sec, tpfOutputs, latestClean] steps, threading the state.
function run(steps, profile = {}, state = initialPolicyState()) {
  const results = [];
  for (const [sec, outputs, latest = humid(sec, 50)] of steps) {
    const r = decide(outputs, latest, state, T0 + sec * S, profile);
    for (const key of ['fan', 'mist']) assert.equal(typeof r[key], 'boolean', `${key} must be a JSON boolean`);
    state = r.nextPolicyState;
    results.push({ sec, ...r });
  }
  return results;
}

test('PM spike: fan ON only after K = 3 consecutive APPROACHING/EXCEEDED evaluations', () => {
  const rising = { pm25: out('pm25', 'APPROACHING', { current: 28, slope: 2, eta: 210 }), pm10: out('pm10', 'CLEAR', { action: 100 }) };
  const r = run([[0, rising], [10, rising], [20, clearPm()], [30, rising], [40, rising], [50, { ...rising, pm25: out('pm25', 'EXCEEDED', { current: 36 }) }]]);
  assert.deepEqual(r.map((x) => x.fan), [false, false, false, false, false, true]);
  assert.match(r[1].reasons.join(), /pm25 APPROACHING \(eta 210 s\) \(2\/3 consecutive\)/);
  assert.match(r[5].reasons.join(), /for 3 consecutive evaluations: fan ON/);
});

test('decline: release only after min ON and a 300 s calm hold', () => {
  const hot = { pm25: out('pm25', 'EXCEEDED', { current: 40, slope: 1 }), pm10: out('pm10', 'CLEAR', { action: 100 }) };
  const calm = { pm25: out('pm25', 'CLEAR', { current: 20, slope: -1 }), pm10: out('pm10', 'CLEAR', { current: 30, slope: 0, action: 100 }) };
  // Fan ON at 20 s. Calm from 30 s: hold met at 330 s (min ON met at 320 s) -> OFF at 330 s.
  const steps = [[0, hot], [10, hot], [20, hot]];
  for (let sec = 30; sec <= 340; sec += 10) steps.push([sec, calm]);
  const r = run(steps);
  const offAt = r.find((x) => x.sec > 20 && !x.fan).sec;
  assert.equal(offAt, 330);
  // Not calm when below action but still rising, or above action - 10% (31.5).
  const rising = run([[0, hot], [10, hot], [20, hot], [400, { ...calm, pm25: out('pm25', 'CLEAR', { current: 20, slope: 0.5 }) }],
    [800, { ...calm, pm25: out('pm25', 'CLEAR', { current: 32, slope: -1 }) }]]);
  assert.deepEqual(rising.map((x) => x.fan), [false, false, true, true, true]);
  // Short calm hold (60 s): min ON (300 s from 20 s) is now the binding limit -> OFF at 320 s.
  const minOn = run(steps, { release_hold_s: 60 });
  assert.equal(minOn.find((x) => x.sec > 20 && !x.fan).sec, 320);
  assert.match(minOn.find((x) => x.sec === 310).reasons.join(), /minimum ON time: fan stays ON \(290 s of 300 s\)/);
});

test('release on flat noisy air: a slight rise far below action counts as not rising (strict rule optional)', () => {
  const hot = { pm25: out('pm25', 'EXCEEDED', { current: 40, slope: 1 }), pm10: out('pm10', 'CLEAR', { action: 100 }) };
  // current 12, slope +0.1/min: 12 + 0.1 * 5 = 12.5 < 31.5 -> not rising toward the threshold.
  const flat = { pm25: out('pm25', 'CLEAR', { current: 12, slope: 0.1 }), pm10: out('pm10', 'CLEAR', { current: 18, slope: 0.2, action: 100 }) };
  const steps = [[0, hot], [10, hot], [20, hot]];
  for (let sec = 30; sec <= 400; sec += 10) steps.push([sec, flat]);
  assert.equal(run(steps).find((x) => x.sec > 20 && !x.fan).sec, 330);
  assert.ok(run(steps, { release_strict_slope: true }).every((x) => x.sec <= 20 || x.fan)); // literal brief: never releases
  // A rise that would reach action - margin (31.5) within the 300 s hold is never calm: 28 + 1 * 5 = 33.
  const creeping = { ...flat, pm25: out('pm25', 'CLEAR', { current: 28, slope: 1 }) };
  const r = run([[0, hot], [10, hot], [20, hot], ...Array.from({ length: 40 }, (_, k) => [30 + 10 * k, creeping])]);
  assert.ok(r.every((x) => x.sec <= 20 || x.fan));
});

test('minimum OFF time: a new PM trigger within 120 s of fan OFF waits', () => {
  const hot = { pm25: out('pm25', 'EXCEEDED', { current: 40, slope: 1 }), pm10: out('pm10', 'CLEAR', { action: 100 }) };
  const calm = clearPm();
  const steps = [[0, hot], [10, hot], [20, hot]];
  for (let sec = 30; sec <= 330; sec += 10) steps.push([sec, calm]); // OFF at 330 s
  steps.push([340, hot], [350, hot], [360, hot], [440, hot], [450, hot]);
  const r = run(steps);
  const at = (sec) => r.find((x) => x.sec === sec).fan;
  assert.deepEqual([at(330), at(360), at(440), at(450)], [false, false, false, true]); // 450 - 330 = 120 s
});

test('CO2 rise: ventilate alert with eta, fan unchanged (ON or OFF)', () => {
  const co2 = out('co2', 'APPROACHING', { current: 1250, slope: 25, action: 1400, eta: 360 });
  const [off] = run([[0, { ...clearPm(), co2 }]]);
  assert.equal(off.fan, false);
  assert.deepEqual(off.alerts, [{ type: 'ventilate', parameter: 'co2', status: 'APPROACHING', eta_s: 360, current: 1250, threshold_action: 1400 }]);
  const hot = { pm25: out('pm25', 'EXCEEDED', { current: 40 }), pm10: out('pm10', 'CLEAR', { action: 100 }) };
  const on = run([[0, hot], [10, hot], [20, hot], [30, { ...hot, co2: out('co2', 'EXCEEDED', { current: 1500, action: 1400 }) }]]);
  assert.equal(on[3].fan, true);
  assert.equal(on[3].alerts[0].eta_s, null); // EXCEEDED has no eta
  assert.equal(run([[0, { ...clearPm(), co2: out('co2', 'CLEAR') }]])[0].alerts.length, 0);
});

test('PM INSUFFICIENT_DATA: previous fan kept up to 120 s, then fan ON and mist OFF', () => {
  const none = { pm25: out('pm25', 'INSUFFICIENT_DATA'), pm10: out('pm10', 'INSUFFICIENT_DATA') };
  const r = run([[0, none, humid(0, 30)], [60, none, humid(60, 30)], [120, none, humid(120, 30)], [130, none, humid(130, 30)]]);
  assert.deepEqual(r.map((x) => [x.fan, x.mist]), [[false, false], [false, false], [false, false], [true, false]]);
  assert.match(r[3].reasons.join(), /fan ON \(fail-safe\), mist OFF/);
  // Missing outputs count as insufficient too; one sufficient PM parameter is enough to decide.
  assert.equal(run([[0, {}], [200, {}]])[1].fan, true);
  assert.equal(run([[0, { pm25: out('pm25', 'CLEAR') }], [200, { pm25: out('pm25', 'CLEAR') }]])[1].fan, false);
});

test('dry air: mist limited to 300 s, then a forced mist-free PM sensing window', () => {
  const steps = [];
  for (let sec = 0; sec <= 700; sec += 10) {
    // While mist runs and until clean PM refills, TPF reports PM INSUFFICIENT_DATA (flags exclude it).
    const pm = sec > 60 && sec < 560 ? { pm25: out('pm25', 'INSUFFICIENT_DATA'), pm10: out('pm10', 'INSUFFICIENT_DATA') } : clearPm();
    steps.push([sec, pm, humid(sec, 30)]);
  }
  const r = run(steps);
  const mistOn = r.filter((x) => x.mist).map((x) => x.sec);
  // ON at 0 s, OFF at 300 s (max); lockout 120 + 60 s and PM refill keep it OFF until clean PM at 560 s.
  assert.equal(mistOn[0], 0);
  assert.equal(r.find((x) => x.sec === 290).mist, true);
  assert.equal(r.find((x) => x.sec === 300).mist, false);
  assert.match(r.find((x) => x.sec === 300).reasons.join(), /maximum 300 s reached; mist-free PM sensing window follows/);
  assert.match(r.find((x) => x.sec === 400).reasons.join(), /mist-free PM sensing window \(120 s settle \+ 60 s sensing\)/);
  assert.match(r.find((x) => x.sec === 500).reasons.join(), /waiting for sufficient clean PM data/);
  assert.equal(r.find((x) => x.sec === 560).mist, true);
  // The self-inflicted PM gap never forced the fan ON.
  assert.ok(r.every((x) => x.fan === false));
  // With PM clean all along, the lockout alone ends at 300 + 180 = 480 s.
  const lockout = run(Array.from({ length: 60 }, (_, k) => [k * 10, clearPm(), humid(k * 10, 30)]));
  assert.deepEqual([lockout.find((x) => x.sec === 470).mist, lockout.find((x) => x.sec === 480).mist], [false, true]);
});

test('humid air: no mist at RH >= rh_high; RH between rh_low and rh_high never starts it', () => {
  for (const rh of [60, 75, 50, 40]) {
    const r = run([[0, clearPm(), humid(0, rh)]]);
    assert.equal(r[0].mist, false, `RH ${rh}`);
  }
  // Running mist stops as soon as RH reaches rh_high.
  const r = run([[0, clearPm(), humid(0, 30)], [10, clearPm(), humid(10, 59.9)], [20, clearPm(), humid(20, 60)]]);
  assert.deepEqual(r.map((x) => x.mist), [true, true, false]);
});

test('missing or stale humidity: no mist', () => {
  for (const latest of [null, { t_ms: T0, humidity: null }, { t_ms: T0 - 61 * S, humidity: 30 }, { humidity: 30 }]) {
    assert.equal(run([[0, clearPm(), latest]])[0].mist, false);
  }
  assert.equal(run([[0, clearPm(), { t_ms: T0 - 60 * S, humidity: 30 }]])[0].mist, true); // 60 s old is fresh
  const r = run([[0, clearPm(), humid(0, 30)], [10, clearPm(), null]]);
  assert.deepEqual(r.map((x) => x.mist), [true, false]);
});

test('mist never runs with PM purification active or PM not known clean', () => {
  const approaching = { pm25: out('pm25', 'APPROACHING', { current: 28, slope: 2, eta: 200 }), pm10: out('pm10', 'CLEAR', { action: 100 }) };
  assert.equal(run([[0, approaching, humid(0, 30)]])[0].mist, false);
  const r = run([[0, clearPm(), humid(0, 30)], [10, approaching, humid(10, 30)]]);
  assert.deepEqual(r.map((x) => x.mist), [true, false]);
  assert.match(r[1].reasons.join(), /mist OFF: PM purification active/);
});

test('mq135 drives the fan only behind mq135_drives_fan (default off)', () => {
  const gas = { ...clearPm(), mq135: out('mq135', 'EXCEEDED', { current: 3000, action: 1600 }) };
  const steps = [[0, gas], [10, gas], [20, gas]];
  assert.equal(run(steps).at(-1).fan, false);
  assert.match(run(steps).at(-1).reasons.join(), /mq135 EXCEEDED \(experimental, uncalibrated\): not used for the fan/);
  assert.equal(run(steps, { mq135_drives_fan: true }).at(-1).fan, true);
});

test('outputs are JSON booleans and reasons are strings; JSON round-trip is exact', () => {
  const r = decide({}, null, { fan: 1, mist: 'yes' }, T0, {});
  assert.equal(typeof r.fan, 'boolean'); assert.equal(typeof r.mist, 'boolean');
  assert.ok(r.reasons.every((x) => typeof x === 'string' && x.length > 0));
  const json = JSON.parse(JSON.stringify({ fan: r.fan, mist: r.mist }));
  assert.deepEqual(Object.values(json).map((v) => typeof v), ['boolean', 'boolean']);
  assert.throws(() => decide({}, null, null, Number.NaN, {}), /now/);
  assert.throws(() => decide({}, null, null, T0, { rh_low: 70, rh_high: 60 }), /rh_low/);
});

test('profile file: every decision setting is a PLACEHOLDER and resolves to the defaults', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/tpf-profiles.json'), 'utf8'));
  assert.match(doc.decision.status, /PLACEHOLDER/);
  for (const [key, entry] of Object.entries(doc.decision.settings)) assert.equal(entry.status, 'PLACEHOLDER', key);
  assert.deepEqual(Object.keys(doc.decision.settings).sort(), Object.keys(DEFAULTS).sort());
  assert.deepEqual(resolveDecisionConfig(doc), { ...DEFAULTS });
  assert.equal(resolveDecisionConfig(doc, 'office').rh_low, 40);
  assert.throws(() => resolveDecisionConfig(doc, 'hospital'), /unknown environment profile/);
});

// --- Real pipeline: RTDB events -> cleanSamples -> tpf -> decide ---

function pipeline(events, nowSec) {
  const { samples } = cleanSamples(events);
  const now = T0 + nowSec * S;
  const outputs = {};
  for (const [parameter, thresholds] of [['pm25', PM], ['pm10', { warn: 50, action: 100 }]]) {
    outputs[parameter] = tpf.evaluateParameter({ parameter, samples: toTpfSamples(samples, parameter), now, thresholds });
  }
  return { outputs, latest: samples.at(-1) };
}

test('pipeline: mist-inflated PM is excluded and never triggers the fan (control: unflagged does)', () => {
  // 20 min at 5 s; PM 10 clean. Mist ON from 600 s to 720 s with PM reading 250 (mist droplets).
  // The policy starts at 300 s with 5 min of history (a cold start without history would hit the
  // insufficient-data fail-safe at 120 s, which is a separate, specified behaviour).
  const events = [];
  for (let sec = 0, k = 0; sec <= 1200; sec += 5, k += 1) {
    const mist = sec >= 600 && sec <= 720;
    events.push({ received_at_ms: T0 + sec * S, sensors: { counter: 500 + k, pm1: mist ? 200 : 6, pm25: mist ? 250 : 10, pm10: mist ? 260 : 15, humidity: 30 }, state: { mist } });
  }
  const runPolicy = (evts) => {
    let state = initialPolicyState();
    let fanEver = false;
    for (let sec = 300; sec <= 1200; sec += 10) {
      const { outputs, latest } = pipeline(evts.filter((e) => e.received_at_ms <= T0 + sec * S), sec);
      const r = decide(outputs, latest, state, T0 + sec * S, { rh_low: 20 }); // mist is external (e.g. ESP2 button); policy mist off
      state = r.nextPolicyState;
      fanEver = fanEver || r.fan;
    }
    return fanEver;
  };
  assert.equal(runPolicy(events), false);
  const unflagged = events.map((e) => ({ ...e, state: { mist: false } }));
  assert.equal(runPolicy(unflagged), true);
});

test('pipeline: reboot zeros are not clean air and do not hide a real PM level', () => {
  // PM 60 (above action 35) for 5 min, reboot, then PM reads 0 for 30 s (PMS warm-up) and 60 again.
  const events = [];
  let counter = 900;
  for (let sec = 0; sec <= 600; sec += 5) {
    if (sec === 300) counter = 1;
    const warm = sec >= 300 && sec < 330;
    events.push({ received_at_ms: T0 + sec * S, sensors: { counter, pm25: warm ? 0 : 60, pm10: warm ? 0 : 70, co2: warm ? 0.0 : 700, humidity: warm ? 0.0 : 45 } });
    counter += 1;
  }
  const { samples } = cleanSamples(events);
  assert.ok(samples.filter((s) => s.t_ms >= T0 + 300 * S && s.t_ms < T0 + 330 * S).every((s) => s.pm25 === null && s.co2 === null));
  const at = pipeline(events.filter((e) => e.received_at_ms <= T0 + 330 * S), 330).outputs.pm25;
  assert.equal(at.status, 'EXCEEDED'); // the zeros did not pull the smoothed value down
  assert.ok(at.current > 59);
});
