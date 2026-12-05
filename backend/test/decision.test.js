'use strict';
// Decision policy (decision.js; P1b, amended in P2 per owner decisions F1-F3). TPF outputs are built by
// hand so each rule is exercised exactly; the last tests run the real pipeline (cleanSamples -> tpf ->
// decide). All data is synthetic.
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
const out = (parameter, status, { current = 10, slope = 0, action = 35, warn = 25, eta = null } = {}) => ({
  parameter, status, current, slope_per_min: slope, threshold_action: action, threshold_warn: warn, eta_s: eta,
});
const clearPm = () => ({ pm25: out('pm25', 'CLEAR'), pm10: out('pm10', 'CLEAR', { action: 100, warn: 50 }) });
const noPm = () => ({ pm25: out('pm25', 'INSUFFICIENT_DATA'), pm10: out('pm10', 'INSUFFICIENT_DATA') });
// A fresh latest clean sample (receipt time = the evaluation time) with humidity and the device's fan.
const humid = (sec, rh, deviceFan = undefined) => ({ t_ms: T0 + sec * S, humidity: rh, device_fan: deviceFan });

// Runs decide() over [sec, tpfOutputs, latestClean] steps, threading the state.
// Mist-policy tests run with mist enabled; the P2b default (mist_enabled: false) is tested separately.
function run(steps, profile = { mist_enabled: true }, state = initialPolicyState()) {
  const results = [];
  for (const [sec, outputs, latest = humid(sec, 50)] of steps) {
    const r = decide(outputs, latest, state, T0 + sec * S, profile);
    for (const key of ['fan', 'mist']) assert.equal(typeof r[key], 'boolean', `${key} must be a JSON boolean`);
    state = r.nextPolicyState;
    results.push({ sec, ...r });
  }
  return results;
}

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

test('F3: device data stale (no new counter > 120 s on receipt time) -> fan ON, mist OFF', () => {
  // Latest clean sample received at 0 s; evaluations later with no newer sample.
  const latest = humid(0, 30, false);
  const r = run([[0, clearPm(), latest], [120, clearPm(), latest], [121, clearPm(), latest]]);
  assert.deepEqual(r.map((x) => x.fan), [false, false, true]); // 120 s is still fresh
  assert.match(r[2].reasons.join(), /device data stale \(no new sensors\.counter for more than 120 s\): fan ON, mist OFF/);
  assert.equal(r[2].mist, false);
  // No data at all is stale too, and the fail-safe overrides the minimum OFF time.
  assert.equal(decide({}, null, initialPolicyState(), T0, {}).fan, true);
  const hot = { pm25: out('pm25', 'EXCEEDED', { current: 40 }), pm10: out('pm10', 'CLEAR', { action: 100, warn: 50 }) };
  const steps = [[0, hot], [10, hot], [20, hot]];
  for (let sec = 30; sec <= 330; sec += 10) steps.push([sec, clearPm()]); // fan OFF at 330 s
  steps.push([340, clearPm(), humid(200, 50)]); // stale 10 s after OFF: fan ON regardless of min OFF
  const fs = run(steps);
  assert.deepEqual([fs.at(-2).fan, fs.at(-1).fan], [false, true]);
  // A running mist stops on the stale fail-safe.
  const m = run([[0, clearPm(), humid(0, 30)], [10, clearPm(), humid(10, 30)], [200, clearPm(), humid(10, 30)]]);
  assert.deepEqual(m.map((x) => x.mist), [true, true, false]);
});

test('F3: fresh device, insufficient PM history -> hold the SERVICE\'s own last fan, mist OFF ("service warming up")', () => {
  for (const serviceFan of [true, false]) {
    for (const deviceFan of [true, false, undefined]) {
      const start = { ...initialPolicyState(), fan: serviceFan, fan_changed_ms: T0 - 600 * S };
      const r = run([[0, noPm(), humid(0, 30, deviceFan)], [200, noPm(), humid(200, 30, deviceFan)]], { mist_enabled: true }, start);
      assert.deepEqual(r.map((x) => [x.fan, x.mist]), [[serviceFan, false], [serviceFan, false]], `service ${serviceFan} device ${deviceFan}`);
      assert.ok(r[0].reasons.includes(`service warming up (PM history insufficient): holding the service's last fan ${serviceFan ? 'ON' : 'OFF'}, mist OFF`));
    }
  }
  // No persisted policy state: OFF.
  assert.equal(run([[0, noPm(), humid(0, 30, true)]])[0].fan, false);
});

test('echo case: forecast fan true, device reports false and follows 5 s later -> no oscillation', () => {
  // 2 Dec defect: the service held the device's fan while warming up; in SMART the device follows the
  // service's forecast with ~5 s delay, so each evaluation flipped the other's state.
  let state = { ...initialPolicyState(), fan: true, fan_changed_ms: T0 - 1000 * S, fan_reason: 'device_stale' };
  let deviceFan = false; // the unit missed the stale fail-safe write while offline
  const fans = [];
  for (let sec = 0; sec <= 180; sec += 5) {
    const d = decide(noPm(), humid(sec, 50, deviceFan), state, T0 + sec * S, {});
    state = d.nextPolicyState;
    fans.push(d.fan);
    deviceFan = d.fan; // SMART: the device follows forecast/fan 5 s later
  }
  assert.ok(fans.every((f) => f === true), fans.join());
});

test('minimum ON / OFF times apply to every fan change except the stale fail-safe OFF -> ON', () => {
  const link = (fan) => ({ update_seen: false, attached_at_ms: T0, device_fan: fan });
  // Waiting-for-update hold: the fan went ON 60 s ago, the device reports OFF -> minimum ON time holds it.
  const on = { ...initialPolicyState(), fan: true, fan_changed_ms: T0 - 60 * S };
  const w = decide(clearPm(), humid(0, 50, false), on, T0, {}, link(false));
  assert.deepEqual([w.fan, w.reason], [true, 'fan on: minimum ON time']);
  // ... and the same after min_on_s.
  const on2 = { ...on, fan_changed_ms: T0 - 300 * S };
  assert.equal(decide(clearPm(), humid(0, 50, false), on2, T0, {}, link(false)).fan, false);
  // Waiting-for-update hold OFF -> ON within minimum OFF time waits.
  const off = { ...initialPolicyState(), fan: false, fan_changed_ms: T0 - 30 * S };
  const w2 = decide(clearPm(), humid(0, 50, true), off, T0, {}, link(true));
  assert.deepEqual([w2.fan, w2.reason], [false, 'fan off: minimum OFF time']);
  // Stale fail-safe OFF -> ON bypasses minimum OFF time.
  assert.equal(decide(clearPm(), null, off, T0, {}).fan, true);
});

test('F3: a cold start with fresh device data never forces the fan ON', () => {
  // 0-300 s at 5 s: TPF still warming up (INSUFFICIENT_DATA), device fresh with fan OFF.
  const steps = Array.from({ length: 61 }, (_, k) => [k * 5, noPm(), humid(k * 5, 50, false)]);
  const r = run(steps);
  assert.ok(r.every((x) => x.fan === false && x.mist === false));
  // And through the real pipeline (ingest-clean -> tpf -> decide) from the first sample on.
  let state = initialPolicyState();
  const events = [];
  for (let sec = 0; sec <= 300; sec += 5) {
    events.push({ received_at_ms: T0 + sec * S, sensors: { counter: 200 + sec / 5, pm25: 10, pm10: 15, humidity: 50 }, state: { fan: false, mist: false, mode: 'SMART' } });
    const { outputs, latest } = pipeline(events, sec);
    const d = decide(outputs, latest, state, T0 + sec * S, {});
    assert.equal(d.fan, false, `t=${sec}`);
    state = d.nextPolicyState;
  }
});

test('F1: mist limited to 180 s, then "PM unmeasured (mist)" until settle + sensing, then normal rules', () => {
  const steps = [];
  for (let sec = 0; sec <= 700; sec += 10) {
    // While mist runs and until clean PM refills, TPF reports PM INSUFFICIENT_DATA (flags exclude it).
    const pm = sec > 60 && sec < 560 ? noPm() : clearPm();
    steps.push([sec, pm, humid(sec, 30, false)]);
  }
  const r = run(steps);
  const at = (sec) => r.find((x) => x.sec === sec);
  assert.equal(at(0).mist, true);
  assert.equal(at(170).mist, true);
  assert.equal(at(180).mist, false);
  assert.match(at(180).reasons.join(), /maximum 180 s reached; mist-free PM sensing window follows/);
  // Blind window: mist ON 0-180 s and settle 120 + sensing 60 s after it (until 360 s).
  for (const sec of [100, 250, 350]) assert.match(at(sec).reasons.join(), /^PM unmeasured \(mist\)/);
  // After 360 s the normal missing-data rules apply again: fresh device -> warming up, device fan held.
  assert.match(at(360).reasons.join(), /service warming up/);
  assert.match(at(550).reasons.join(), /service warming up/);
  assert.equal(at(550).mist, false);
  assert.equal(at(560).mist, true); // PM clean again
  assert.ok(r.every((x) => x.fan === false)); // the self-inflicted PM gap never forced the fan ON
  // With PM clean all along, the 180 s settle + sensing lockout alone ends at 180 + 180 = 360 s.
  const lockout = run(Array.from({ length: 60 }, (_, k) => [k * 10, clearPm(), humid(k * 10, 30)]));
  assert.deepEqual([lockout.find((x) => x.sec === 350).mist, lockout.find((x) => x.sec === 360).mist], [false, true]);
  assert.match(lockout.find((x) => x.sec === 300).reasons.join(), /mist-free PM sensing window \(120 s settle \+ 60 s sensing\)/);
});

test('F1: mist starts only if every PM parameter is CLEAR, at or below warn, and not rising', () => {
  const dry = (pm) => run([[0, pm, humid(0, 30)]])[0];
  assert.equal(dry(clearPm()).mist, true);
  // CLEAR but above warn (25 < 28 < 35).
  assert.equal(dry({ ...clearPm(), pm25: out('pm25', 'CLEAR', { current: 28 }) }).mist, false);
  assert.equal(dry({ ...clearPm(), pm25: out('pm25', 'CLEAR', { current: 25 }) }).mist, true); // at warn is ok
  // Rising toward the threshold: 20 + 3 * 5 = 35 >= 31.5.
  assert.equal(dry({ ...clearPm(), pm25: out('pm25', 'CLEAR', { current: 20, slope: 3 }) }).mist, false);
  // Slight rise that stays far below (10 + 0.1 * 5 = 10.5): not rising.
  assert.equal(dry({ ...clearPm(), pm25: out('pm25', 'CLEAR', { current: 10, slope: 0.1 }) }).mist, true);
  // pm10 must qualify too; a missing PM parameter blocks mist.
  assert.equal(dry({ ...clearPm(), pm10: out('pm10', 'CLEAR', { current: 60, action: 100, warn: 50 }) }).mist, false);
  assert.equal(dry({ pm25: out('pm25', 'CLEAR') }).mist, false);
  const reason = dry({ ...clearPm(), pm25: out('pm25', 'CLEAR', { current: 28 }) }).reasons.join();
  assert.match(reason, /PM not known clean/);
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
  for (const latest of [{ t_ms: T0, humidity: null }, { t_ms: T0 - 61 * S, humidity: 30 }, null]) {
    assert.equal(run([[0, clearPm(), latest]])[0].mist, false);
  }
  assert.equal(run([[0, clearPm(), { t_ms: T0 - 60 * S, humidity: 30 }]])[0].mist, true); // 60 s old is fresh
  const r = run([[0, clearPm(), humid(0, 30)], [10, clearPm(), { t_ms: T0 + 10 * S, humidity: null }]]);
  assert.deepEqual(r.map((x) => x.mist), [true, false]);
});

test('mist never runs with PM purification active', () => {
  const approaching = { pm25: out('pm25', 'APPROACHING', { current: 28, slope: 2, eta: 200 }), pm10: out('pm10', 'CLEAR', { action: 100, warn: 50 }) };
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

test('profile file: timing values PLACEHOLDER, owner-set values sourced, resolves to the defaults', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/tpf-profiles.json'), 'utf8'));
  assert.match(doc.decision.status, /PLACEHOLDER/);
  const ownerSet = ['mist_enabled', 'rh_low', 'rh_high'];
  for (const [key, entry] of Object.entries(doc.decision.settings)) {
    if (ownerSet.includes(key)) { assert.equal(entry.status, 'OWNER_SET', key); assert.match(entry.source, /owner decision/); }
    else assert.equal(entry.status, 'PLACEHOLDER', key);
  }
  assert.deepEqual(Object.keys(doc.decision.settings).sort(), Object.keys(DEFAULTS).sort());
  assert.deepEqual(resolveDecisionConfig(doc), { ...DEFAULTS });
  const office = resolveDecisionConfig(doc, 'office');
  assert.deepEqual([office.rh_low, office.rh_high, office.mist_enabled], [35, 60, false]);
  assert.throws(() => resolveDecisionConfig(doc, 'hospital'), /unknown environment profile/);
  assert.throws(() => decide({}, null, null, T0, { mist_enable: true }), /unknown decision setting/);
});

test('P2b: mist_enabled defaults to false -> mist always OFF, reason "mist disabled"', () => {
  assert.equal(DEFAULTS.mist_enabled, false);
  // Dry air, PM known clean: the conditions that start mist when enabled (see the F1 tests).
  const steps = Array.from({ length: 40 }, (_, k) => [k * 10, clearPm(), humid(k * 10, 20)]);
  for (const r of run(steps, {})) {
    assert.equal(r.mist, false);
    assert.ok(r.reasons.includes('mist disabled'));
  }
  assert.equal(run(steps, { mist_enabled: true })[0].mist, true); // control
  // Disabling turns a running mist OFF at the next evaluation.
  const on = run([[0, clearPm(), humid(0, 20)]]);
  assert.equal(on[0].mist, true);
  assert.equal(decide(clearPm(), humid(10, 20), on[0].nextPolicyState, T0 + 10 * S, {}).mist, false);
});

test('P2b: freshness baseline - waiting for device update, then stale after 120 s without a change', () => {
  const link = (fan, seen = false) => ({ update_seen: seen, attached_at_ms: T0, device_fan: fan });
  const latest = humid(0, 50, true); // a snapshot that looks fresh by receipt time
  for (const fan of [true, false]) {
    const r = decide(clearPm(), latest, initialPolicyState(), T0 + 120 * S, { mist_enabled: true }, link(fan));
    assert.deepEqual([r.fan, r.mist, r.reason], [fan, false, 'waiting for device update']);
    assert.match(r.reasons.join(), /first snapshot after attaching is a baseline only/);
  }
  const stale = decide(clearPm(), humid(121, 50, false), initialPolicyState(), T0 + 121 * S, {}, link(false));
  assert.deepEqual([stale.fan, stale.mist, stale.reason], [true, false, 'device data stale']);
  assert.match(stale.reasons.join(), /no sensors\.counter change since the service attached 121 s ago/);
  // Unknown device fan while waiting: keep the policy's fan.
  assert.equal(decide(noPm(), null, initialPolicyState(), T0, {}, { update_seen: false, attached_at_ms: T0 }).fan, false);
  // Once an update is seen the ordinary rules apply (no link = the P1b/P2 behaviour).
  const seen = decide(clearPm(), latest, initialPolicyState(), T0 + 300 * S, {}, link(true, true));
  assert.equal(seen.reason, 'device data stale'); // latest receipt 300 s old
  assert.equal(decide(clearPm(), humid(300, 50), initialPolicyState(), T0 + 300 * S, {}, link(true, true)).reason, 'PM clear');
});

test('P2b: one short reason string per decision', () => {
  const hot = { pm25: out('pm25', 'EXCEEDED', { current: 40 }), pm10: out('pm10', 'CLEAR', { action: 100, warn: 50 }) };
  const r = run([[0, hot], [10, hot], [20, hot], [30, clearPm()], [400, clearPm()], [410, noPm()]]);
  assert.deepEqual(r.map((x) => x.reason), [
    'PM trigger pending', 'PM trigger pending', 'fan on: pm25 EXCEEDED', 'fan on: release hold', 'fan off: PM clear', 'service warming up',
  ]);
  const co2 = run([[0, { ...clearPm(), co2: out('co2', 'APPROACHING', { action: 1400, eta: 300 }) }]], {});
  assert.equal(co2[0].reason, 'co2: ventilate');
  assert.equal(run([[0, clearPm(), humid(0, 20)]])[0].reason, 'mist on: dry air');
  for (const x of [...r, ...co2]) assert.ok(typeof x.reason === 'string' && x.reason.length <= 40, x.reason);
});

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

// --- P3: forecast model input (ai-client.js decisionInput) ---
// PM action 60 as in the home profile. `model` is the 7th decide() argument.
const PM60 = (current, status = 'CLEAR', slope = 0) => ({
  pm25: out('pm25', status, { current, slope, action: 60, warn: 36 }), pm10: out('pm10', 'CLEAR', { current: current * 1.4, action: 100, warn: 60 }),
});
const highModel = { p50_10: 64, p50_30: 72, trend: 'rising' };
function runModel(steps, profile = {}, state = initialPolicyState()) {
  const results = [];
  for (const [sec, outputs, model, latest = humid(sec, 50), link = null] of steps) {
    const r = decide(outputs, latest, state, T0 + sec * S, profile, link, model);
    state = r.nextPolicyState;
    results.push({ sec, ...r });
  }
  return results;
}

test('model: p50 >= action and rising counts as one APPROACHING evaluation; fan ON only after K = 3', () => {
  const r = runModel([[0, PM60(45), highModel], [5, PM60(46), highModel], [10, PM60(47), highModel]]);
  assert.deepEqual(r.map((x) => x.fan), [false, false, true]);
  assert.deepEqual(r.map((x) => x.reason), ['pending: forecast 10 min: 64', 'pending: forecast 10 min: 64', 'fan on: forecast 10 min: 64']);
  assert.match(r[2].reasons[0], /^forecast 10 min: 64 \(model p50 >= action 60, rising\) for 3 consecutive evaluations: fan ON$/);
  // 30 min horizon when 10 min is below action.
  assert.equal(runModel([[0, PM60(45), { p50_10: 55, p50_30: 72, trend: 'rising' }]])[0].reason, 'pending: forecast 30 min: 72');
  // A gap in the model input resets the count, like a CLEAR TPF evaluation.
  const gap = runModel([[0, PM60(45), highModel], [5, PM60(45), highModel], [10, PM60(45), null], [15, PM60(45), highModel]]);
  assert.deepEqual(gap.map((x) => x.nextPolicyState.pm_trigger_count), [1, 2, 0, 1]);
});

test('model: no trigger below action, when not rising, or without a pm25 action level', () => {
  for (const model of [{ p50_10: 59, p50_30: 59.9, trend: 'rising' }, { p50_10: null, p50_30: null, trend: 'rising' }]) {
    const r = runModel([[0, PM60(45), model], [5, PM60(45), model], [10, PM60(45), model]]);
    assert.deepEqual(r.map((x) => x.fan), [false, false, false]);
    assert.equal(r[2].reason, 'PM clear');
  }
  // Not rising: no smoothed current, and the runtime's trend is not "rising".
  const flat = { pm25: { ...out('pm25', 'CLEAR', { action: 60 }), current: null }, pm10: out('pm10', 'CLEAR', { action: 100 }) };
  assert.equal(runModel([[0, flat, { p50_10: 70, p50_30: 70, trend: 'steady' }]])[0].nextPolicyState.pm_trigger_count, 0);
  assert.equal(runModel([[0, flat, { p50_10: 70, p50_30: 70, trend: 'rising' }]])[0].nextPolicyState.pm_trigger_count, 1);
  const noAction = { pm25: { ...out('pm25', 'CLEAR'), threshold_action: null }, pm10: out('pm10', 'CLEAR', { action: 100 }) };
  assert.equal(runModel([[0, noAction, highModel]])[0].nextPolicyState.pm_trigger_count, 0);
});

test('model: undefined = no model (identical to before); null = unavailable, TPF only, reason says so', () => {
  const steps = [[0, PM60(45)], [5, PM60(70, 'EXCEEDED')], [10, PM60(70, 'EXCEEDED')], [15, PM60(70, 'EXCEEDED')], [400, PM60(20)], [800, PM60(20)]];
  let a = initialPolicyState();
  let b = initialPolicyState();
  for (const [sec, o] of steps) {
    const x = decide(o, humid(sec, 50), a, T0 + sec * S, {});
    const y = decide(o, humid(sec, 50), b, T0 + sec * S, {}, null, undefined);
    assert.deepEqual(y, x);
    a = x.nextPolicyState; b = y.nextPolicyState;
  }
  const un = runModel([[0, PM60(20), null], [5, PM60(70, 'EXCEEDED'), null], [10, PM60(70, 'EXCEEDED'), null], [15, PM60(70, 'EXCEEDED'), null]]);
  assert.equal(un[0].reason, 'PM clear, model unavailable');
  assert.ok(un[0].reasons.includes('model unavailable: TPF only'));
  assert.deepEqual(un.map((x) => x.fan), [false, false, false, true]); // TPF still drives the fan
  assert.equal(un[3].reason, 'fan on: pm25 EXCEEDED');
});

test('model: every safety rule is unchanged (stale fail-safe, waiting, warm-up hold, minimum ON/OFF, mist disabled)', () => {
  // Stale device: fail-safe ON whatever the model says (here: clean forecast).
  const calm = { p50_10: 5, p50_30: 5, trend: 'falling' };
  assert.deepEqual(pick(runModel([[0, PM60(10), calm, { t_ms: T0 - 200 * S, humidity: 50 }]])[0]), [true, false, 'device data stale']);
  // Waiting for the first device update: hold the device's fan even with a high forecast.
  assert.deepEqual(pick(runModel([[0, PM60(45), highModel, humid(0, 50, false), { update_seen: false, attached_at_ms: T0, device_fan: false }]])[0]),
    [false, false, 'waiting for device update']);
  // Warming up (no PM history): the service's own last fan, never the model.
  const warm = runModel([[0, noPm(), highModel], [5, noPm(), highModel], [10, noPm(), highModel]]);
  assert.ok(warm.every((x) => x.fan === false && x.reason === 'service warming up'));
  // Minimum OFF time holds a model trigger 60 s after the fan went OFF.
  const offAt = { ...initialPolicyState(), fan: false, fan_changed_ms: T0 - 60 * S };
  const held = runModel([[0, PM60(45), highModel], [5, PM60(45), highModel], [10, PM60(45), highModel]], {}, offAt);
  assert.deepEqual([held[2].fan, held[2].reason], [false, 'fan off: minimum OFF time']);
  // Mist stays OFF (disabled by default) even in dry air with a calm forecast.
  assert.ok(runModel([[0, PM60(10), calm, humid(0, 20)]])[0].reasons.includes('mist disabled'));
  // Release is blocked while the model still predicts >= action; it resumes when the forecast clears.
  const on = { ...initialPolicyState(), fan: true, fan_changed_ms: T0 - 900 * S, fan_reason: 'pm' };
  const r = runModel([[0, PM60(30), highModel], [400, PM60(30), highModel], [405, PM60(30), calm], [710, PM60(30), calm]], {}, on);
  assert.deepEqual(r.map((x) => [x.fan, x.reason]), [
    [true, 'fan on: forecast 10 min: 64'], [true, 'fan on: forecast 10 min: 64'], [true, 'fan on: release hold'], [false, 'fan off: PM clear'],
  ]);
});
function pick(x) { return [x.fan, x.mist, x.reason]; }
