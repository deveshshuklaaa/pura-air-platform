'use strict';
// Prediction service (P2 shadow, P2b go-live). Offline only: fake RTDB adapter, fake clock, temp
// directory. Nothing here loads Firebase or contacts a network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SERVICE = path.join(__dirname, '..', 'prediction-service.js');
const svc = require('../prediction-service');
const { POLICY_VERSION } = require('../decision');
const profilesDoc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'tpf-profiles.json'), 'utf8'));

const T0 = Date.UTC(2026, 11, 2, 12);
const S = 1000;
const DEVICE = 'TEST-001';
const SHADOW = `devices/${DEVICE}/forecast_shadow`;
const LIVE = `devices/${DEVICE}/forecast`;
const PAYLOAD_KEYS = ['alerts', 'aqi_10min', 'aqi_30min', 'calculated_at', 'cause', 'fan', 'fc', 'mist', 'reason', 'tpf', 'v'];

function fakeRtdb({ fail = false } = {}) {
  const listeners = new Map();
  const writes = [];
  return {
    writes,
    listeners,
    fail,
    onValue(p, onData) { listeners.set(p, onData); return () => listeners.delete(p); },
    set(p, value) {
      if (this.fail) return Promise.reject(Object.assign(new Error('denied'), { code: 'PERMISSION_DENIED' }));
      writes.push({ path: p, value: JSON.parse(JSON.stringify(value)) });
      return Promise.resolve();
    },
    emit(p, value) { listeners.get(p)(value); },
  };
}

function harness({ rtdb = fakeRtdb(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-svc-')), mode = 'shadow', doc = profilesDoc, start = true } = {}) {
  const clock = { t: T0 };
  const logs = [];
  const service = svc.createService({ deviceId: DEVICE, rtdb, mode, now: () => clock.t, recordingsDir: dir, profilesDoc: doc, log: (l) => logs.push(l) });
  if (start) service.start({ timers: false });
  // One ESP1 upload at `sec`: sensors then state (contract §1), received at the fake clock.
  const upload = (sec, counter, values = {}, state = {}) => {
    clock.t = T0 + sec * S;
    const reading = { pm1: 6, pm25: 10, pm10: 15, co2: 650, temperature: 26, humidity: 50, mq135_raw: 1800, ...values };
    rtdb.emit(`devices/${DEVICE}/sensors`, { ...reading, counter, timestamp: 123456 });
    rtdb.emit(`devices/${DEVICE}/state`, { ...reading, fan: false, mist: false, mode: 'SMART', last_updated: 123456, ...state });
  };
  const tickAt = async (sec) => { clock.t = T0 + sec * S; await service.tick(); };
  const shadowWrites = () => rtdb.writes.filter((w) => w.path === SHADOW).map((w) => w.value);
  return { service, rtdb, dir, clock, logs, upload, tickAt, shadowWrites };
}

const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const compareLines = (h) => readJsonl(path.join(h.dir, `${DEVICE}-shadow-compare.jsonl`));

// --- Write paths and modes ---

test('write paths are derived from the mode: shadow = forecast_shadow; live = forecast + forecast_shadow', () => {
  assert.deepEqual(svc.WRITE_PATHS_BY_MODE, { shadow: ['devices/<id>/forecast_shadow'], live: ['devices/<id>/forecast', 'devices/<id>/forecast_shadow'] });
  assert.deepEqual(svc.allowedWritePaths('shadow', DEVICE), [SHADOW]);
  assert.deepEqual(svc.allowedWritePaths('live', DEVICE), [LIVE, SHADOW]);
  assert.throws(() => svc.allowedWritePaths('debug', DEVICE), /unknown mode/);
  assert.throws(() => svc.allowedWritePaths('live', '../x'), /invalid device id/);
});

test('write guard: everything outside the mode\'s allow-list throws before I/O', () => {
  const rtdb = fakeRtdb();
  const others = [
    `devices/${DEVICE}/controls`, `devices/${DEVICE}/controls/mode`, `devices/${DEVICE}/sensors`, `devices/${DEVICE}/state`,
    `devices/${DEVICE}/status`, `device_access/uid/${DEVICE}`, `devices/${DEVICE}/forecast_shadow/fan`, `devices/${DEVICE}/forecast/fan`,
    'devices/TEST-002/forecast_shadow', 'devices/TEST-002/forecast', `devices/${DEVICE}`, '', `devices/${DEVICE}/forecast_shadow/../forecast`,
  ];
  for (const p of [...others, LIVE]) assert.throws(() => svc.writeGuarded(rtdb, DEVICE, 'shadow', p, {}), /write refused/, `shadow ${p}`);
  for (const p of others) assert.throws(() => svc.writeGuarded(rtdb, DEVICE, 'live', p, {}), /write refused/, `live ${p}`);
  assert.throws(() => svc.writeGuarded(rtdb, DEVICE, undefined, SHADOW, {}), /unknown mode/);
  assert.equal(rtdb.writes.length, 0);
  svc.writeGuarded(rtdb, DEVICE, 'shadow', SHADOW, {});
  svc.writeGuarded(rtdb, DEVICE, 'live', LIVE, {});
  svc.writeGuarded(rtdb, DEVICE, 'live', SHADOW, {});
  assert.deepEqual(rtdb.writes.map((w) => w.path), [SHADOW, LIVE, SHADOW]);
});

test('source guard: forecast is a write target only in the guarded live entry; one guarded set()', () => {
  const source = fs.readFileSync(SERVICE, 'utf8');
  const lines = source.split('\n');
  const hits = lines.filter((l) => /\/forecast['"`]/.test(l));
  assert.equal(hits.length, 1, hits.join('\n'));
  assert.match(hits[0], /^\s*live: Object\.freeze\(\['devices\/<id>\/forecast', 'devices\/<id>\/forecast_shadow'\]\), \/\/ guarded live branch$/);
  // adapter set() + the guarded rtdb.set() call + the in-memory historyPending Map
  assert.equal((source.match(/\.set\s*\(/g) || []).length, 3);
  assert.deepEqual(source.match(/rtdb\.set\(/g), ['rtdb.set(']);
  assert.deepEqual(source.match(/historyPending\.set\(/g), ['historyPending.set(']);
  // The only Firestore write goes through history.js's guard (devices/<id>/history/<numeric id>).
  assert.deepEqual(source.match(/historyStore\.[a-z]+\(|hist\.writeHistoryGuarded\(/gi), ['hist.writeHistoryGuarded(']);
  assert.equal(svc.HISTORY_WRITE_PATH, 'devices/<id>/history/<numeric id>');
  assert.match(source, /function writeGuarded\(rtdb, deviceId, mode, targetPath, value\) \{\n  if \(!allowedWritePaths\(mode, deviceId\)\.includes\(targetPath\)\) \{/);
  for (const forbidden of [/\.update\s*\(/, /\.remove\s*\(/, /\.push\s*\(\s*\)/, /\.transaction\s*\(/, /onDisconnect/, /firestore\s*[.(]/i, /\.setWithPriority/]) {
    assert.doesNotMatch(source, forbidden, String(forbidden));
  }
  assert.deepEqual(source.match(/\.on\('[a-z_]+'/g), [".on('value'"]);
  assert.deepEqual(source.match(/rtdb\.onValue\(`[^`]+`/g), ['rtdb.onValue(`devices/${deviceId}/sensors`', 'rtdb.onValue(`devices/${deviceId}/state`']);
});

test('requiring the module does not load Firebase', () => {
  const loaded = Object.keys(require.cache).filter((k) => /[\\/](firebase\.js|firebase-admin[\\/])/.test(k));
  assert.deepEqual(loaded, []);
});

test('start gate: every refusal path, and the accepted shadow/live combinations', () => {
  const a = (argv) => svc.checkStart(svc.parseArgs(argv), profilesDoc);
  const base = ['--device', DEVICE, '--i-approve-shadow-write'];
  const refusals = [
    [['--shadow', '--i-approve-shadow-write'], /--device <id> is required/],
    [['--device', 'bad/id', '--shadow', '--i-approve-shadow-write'], /--device <id> is required/],
    [base, /choose exactly one of --shadow or --live/],
    [[...base, '--shadow', '--live'], /choose exactly one/],
    [['--device', DEVICE, '--shadow'], /pass --i-approve-shadow-write/],
    [['--device', DEVICE, '--live', '--i-approve-live-forecast'], /pass --i-approve-shadow-write/],
    [[...base, '--live'], /--live drives the real relays in SMART mode: pass --i-approve-live-forecast/],
    [[...base, '--shadow', '--i-approve-live-forecast'], /live approval flags are only valid with --live/],
    [[...base, '--shadow', '--i-approve-live-mist'], /only valid with --live/],
    [[...base, '--shadow', '--profile', 'hospital'], /unknown --profile/],
  ];
  for (const [argv, message] of refusals) assert.match(a(argv).refuse || '', message, argv.join(' '));
  assert.deepEqual(a([...base, '--shadow']), { mode: 'shadow', profile: 'home' });
  assert.deepEqual(a([...base, '--live', '--i-approve-live-forecast', '--profile', 'office']), { mode: 'live', profile: 'office' });
  // mist_enabled=true in the profile: live needs --i-approve-live-mist; shadow does not.
  const mistDoc = JSON.parse(JSON.stringify(profilesDoc));
  mistDoc.decision.settings.mist_enabled.value = true;
  const m = (argv) => svc.checkStart(svc.parseArgs(argv), mistDoc);
  assert.match(m([...base, '--live', '--i-approve-live-forecast']).refuse, /mist_enabled is true in profile home: pass --i-approve-live-mist/);
  assert.deepEqual(m([...base, '--live', '--i-approve-live-forecast', '--i-approve-live-mist']), { mode: 'live', profile: 'home' });
  assert.deepEqual(m([...base, '--shadow']), { mode: 'shadow', profile: 'home' });
});

test('CLI refusals exit 2 before loading Firebase', () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS|GCLOUD_PROJECT|GOOGLE_CLOUD_PROJECT)/.test(key)) delete env[key];
  for (const [args, message] of [
    [[], /--device <id> is required/],
    [['--device', DEVICE, '--i-approve-shadow-write'], /choose exactly one of --shadow or --live/],
    [['--device', DEVICE, '--shadow'], /pass --i-approve-shadow-write/],
    [['--device', DEVICE, '--live', '--i-approve-shadow-write'], /pass --i-approve-live-forecast/],
  ]) {
    const run = spawnSync(process.execPath, [SERVICE, ...args], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, message);
    assert.equal(run.stdout, '');
  }
});

// --- Compact payload ---

test('compact payload: keys, status codes, eta only when APPROACHING, <= 3 alert codes, worst case <= 700 bytes', () => {
  const longest = (list) => list.reduce((a, b) => (b.length > a.length ? b : a));
  const worstOutputs = {
    pm25: { status: 'APPROACHING', eta_s: 599.6 }, pm10: { status: 'APPROACHING', eta_s: 600 }, co2: { status: 'APPROACHING', eta_s: 600 },
  };
  const worst = svc.compactPayload(
    { fan: true, mist: true, reason: 'x'.repeat(40), alerts: [{ type: 'ventilate' }] }, // decision tests cap reason at 40 chars
    worstOutputs, { aqi_10min: 500, aqi_30min: 500 }, 8640000000000000,
    { // P3: every model field at its widest (PM2.5 is clipped to 0-999 by the runtime; tta_min <= 60)
      forecast: { h10: { p10: 999, p50: 999, p90: 999 }, h30: { p10: 999, p50: 999, p90: 999 }, h60: { p10: 999, p50: 999, p90: 999 }, minutes_to_alert: 999, trend: 'rising' },
      cause: { label: 'cooking', uncertain: false },
    },
  );
  worst.alerts = ['DEVICE_STALE', 'PM_EXCEEDED', 'CO2_VENTILATE']; // all three codes
  const bytes = Buffer.byteLength(JSON.stringify(worst), 'utf8');
  assert.ok(bytes <= svc.MAX_PAYLOAD_BYTES, `${bytes} bytes`);
  assert.deepEqual(Object.keys(worst).sort(), PAYLOAD_KEYS);
  assert.deepEqual(worst.tpf.pm25, { s: 'APPROACHING', eta: 600 });
  assert.deepEqual(worst.fc, { p10_10: 999, p50_10: 999, p50_30: 999, p90_30: 999, p50_60: 999, tta_min: 999 });
  assert.equal(worst.cause, 'cooking');
  assert.equal(longest(Object.values(svc.STATUS_CODES)), 'APPROACHING');
  const p = svc.compactPayload({ fan: false, mist: false, reason: 'device data stale', alerts: [{ type: 'ventilate' }] },
    { pm25: { status: 'EXCEEDED', eta_s: null }, pm10: { status: 'INSUFFICIENT_DATA', eta_s: null }, co2: { status: 'CLEAR', eta_s: 1234 } },
    { aqi_10min: null, aqi_30min: null }, T0);
  assert.deepEqual(p.tpf, { pm25: { s: 'EXCEEDED', eta: null }, pm10: { s: 'NO_DATA', eta: null }, co2: { s: 'CLEAR', eta: null } });
  assert.deepEqual(p.alerts, ['DEVICE_STALE', 'PM_EXCEEDED', 'CO2_VENTILATE']);
  assert.deepEqual([p.fc, p.cause], [null, null]); // no model answer
  assert.equal(p.v, POLICY_VERSION);
});

// --- Behaviour ---

test('refresh cadence <= 30 s (25 s target) while nothing changes; payload compact and boolean', async () => {
  const h = harness();
  for (let sec = 0; sec <= 240; sec += 5) { h.upload(sec, 100 + sec / 5); await h.tickAt(sec); }
  const times = h.shadowWrites().map((v) => (v.calculated_at - T0) / S);
  // 25 s refresh on a 5 s tick (contract §7 needs <= 30 s; P2 used 30 s, which tick jitter could exceed).
  assert.deepEqual(times, [0, 25, 50, 75, 100, 125, 150, 175, 200, 225]);
  for (const v of h.shadowWrites()) {
    assert.deepEqual(Object.keys(v).sort(), PAYLOAD_KEYS);
    assert.equal(typeof v.fan, 'boolean');
    assert.equal(typeof v.mist, 'boolean');
    assert.equal(v.fan, false);
    assert.ok(Buffer.byteLength(JSON.stringify(v)) <= svc.MAX_PAYLOAD_BYTES);
    for (const t of Object.values(v.tpf)) assert.ok(['CLEAR', 'APPROACHING', 'EXCEEDED', 'NO_DATA'].includes(t.s));
  }
  assert.equal(h.shadowWrites()[0].reason, 'waiting for device update');
  assert.equal(h.shadowWrites()[1].reason, 'service warming up');
  assert.equal(h.shadowWrites().at(-1).tpf.pm25.s, 'CLEAR');
  assert.equal(h.rtdb.writes.every((w) => w.path === SHADOW), true);
});

test('live mode: every payload goes to forecast and forecast_shadow; shadow mode never touches forecast', async () => {
  const live = harness({ mode: 'live' });
  assert.deepEqual(live.service.targets, [LIVE, SHADOW]);
  for (let sec = 0; sec <= 60; sec += 5) { live.upload(sec, 100 + sec / 5); await live.tickAt(sec); }
  const byPath = (p) => live.rtdb.writes.filter((w) => w.path === p).map((w) => w.value);
  assert.ok(byPath(LIVE).length > 0);
  assert.deepEqual(byPath(LIVE), byPath(SHADOW));
  await live.service.stop();
  assert.deepEqual(live.rtdb.writes.slice(-2).map((w) => w.path).sort(), [LIVE, SHADOW].sort());
  for (const w of live.rtdb.writes.slice(-2)) assert.deepEqual([w.value.fan, w.value.mist, w.value.reason], [false, false, 'service stopping']);
  assert.match(live.logs[0], /mode=live .* targets=forecast,forecast_shadow history=off$/);
  const shadow = harness();
  for (let sec = 0; sec <= 60; sec += 5) { shadow.upload(sec, 100 + sec / 5); await shadow.tickAt(sec); }
  await shadow.service.stop();
  assert.ok(shadow.rtdb.writes.every((w) => w.path === SHADOW));
});

test('freshness baseline: a stale snapshot at start is not fresh; waiting -> stale after 120 s; a change makes it fresh', async () => {
  // Recordings that look fresh (last one 5 s before start) and a first snapshot with the same counter.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-svc-'));
  const lines = [];
  for (let sec = -600; sec <= -5; sec += 5) {
    const r = { pm25: 10, pm10: 15, co2: 650, temperature: 26, humidity: 50 };
    lines.push(JSON.stringify({ received_at_ms: T0 + sec * S, kind: 'sensors', sensors: { ...r, counter: 1000 + sec / 5 }, state: { ...r, fan: true, mist: false, mode: 'SMART' } }));
  }
  fs.writeFileSync(svc.recordingFile(dir, DEVICE, T0), `${lines.join('\n')}\n`);
  const h = harness({ dir });
  h.upload(0, 999, {}, { fan: true }); // the device's last upload, delivered again on attach
  for (let sec = 0; sec <= 120; sec += 5) await h.tickAt(sec);
  const waiting = compareLines(h).filter((c) => c.t <= T0 + 120 * S);
  assert.ok(waiting.every((c) => c.reason === 'waiting for device update' && c.shadow_fan === true && c.shadow_mist === false && c.device_update_seen === false));
  assert.match(h.service.statusLine(), /device=waiting/);
  await h.tickAt(125);
  const stale = compareLines(h).at(-1);
  assert.deepEqual([stale.reason, stale.shadow_fan, stale.shadow_mist], ['device data stale', true, false]);
  assert.match(h.service.statusLine(), /device=stale/);
  // The device writes again: counter changes -> fresh (warm-start history makes TPF ready at once).
  h.upload(130, 1000, {}, { fan: false });
  await h.tickAt(130);
  const fresh = compareLines(h).at(-1);
  assert.equal(fresh.device_update_seen, true);
  assert.notEqual(fresh.reason, 'device data stale');
  assert.notEqual(fresh.reason, 'waiting for device update');
  assert.match(h.service.statusLine(), /device=fresh/);
});

test('no sensors at all after attaching: waiting, then stale fail-safe after 120 s', async () => {
  const h = harness();
  await h.tickAt(0);
  await h.tickAt(120);
  assert.equal(compareLines(h).at(-1).reason, 'waiting for device update');
  await h.tickAt(121);
  assert.deepEqual([h.shadowWrites().at(-1).fan, h.shadowWrites().at(-1).reason], [true, 'device data stale']);
  assert.deepEqual(h.shadowWrites().at(-1).alerts, ['DEVICE_STALE']);
});

test('mist disabled by default: mist always false (dry air, clean PM), reason recorded', async () => {
  const h = harness();
  for (let sec = 0; sec <= 400; sec += 5) { h.upload(sec, 100 + sec / 5, { humidity: 20 }); await h.tickAt(sec); }
  assert.ok(h.shadowWrites().every((v) => v.mist === false));
  assert.ok(compareLines(h).every((c) => c.reasons.includes('mist disabled')));
  // Control: the same run with mist enabled in the profile does mist.
  const doc = JSON.parse(JSON.stringify(profilesDoc));
  doc.decision.settings.mist_enabled.value = true;
  const m = harness({ doc });
  for (let sec = 0; sec <= 400; sec += 5) { m.upload(sec, 100 + sec / 5, { humidity: 20 }); await m.tickAt(sec); }
  assert.ok(m.shadowWrites().some((v) => v.mist === true));
});

test('immediate write on change: device goes stale -> fan ON, mist OFF, DEVICE_STALE', async () => {
  const h = harness();
  for (let sec = 0; sec <= 60; sec += 5) { h.upload(sec, 100 + sec / 5); await h.tickAt(sec); }
  for (let sec = 65; sec <= 185; sec += 5) await h.tickAt(sec);
  const last = h.shadowWrites().at(-1);
  assert.equal((last.calculated_at - T0) / S, 185); // not at the next 25 s refresh
  assert.deepEqual([last.fan, last.mist, last.reason, last.alerts], [true, false, 'device data stale', ['DEVICE_STALE']]);
  assert.match(h.service.statusLine(), /^status mode=shadow device=stale last_counter=112 fan=ON mist=OFF write=ok history=off model=off$/);
});

test('immediate write when a CO2 ventilate alert appears (action 1500 ppm), fan unchanged', async () => {
  const h = harness();
  // CO2 rises +60 ppm/min from 300 s: 650 -> 1450 at 1100 s. Thresholds are now 1000 / 1500 (P2b).
  for (let sec = 0; sec <= 1200; sec += 5) {
    h.upload(sec, 100 + sec / 5, { co2: sec < 300 ? 650 : 650 + (sec - 300) });
    await h.tickAt(sec);
  }
  const writes = h.shadowWrites();
  const i = writes.findIndex((v) => v.alerts.includes('CO2_VENTILATE'));
  assert.ok(i > 0, 'a ventilate alert was published');
  const first = writes[i];
  assert.ok(first.calculated_at - writes[i - 1].calculated_at < 25 * S, 'alert write did not wait for the refresh');
  assert.equal(first.fan, false);
  assert.equal(first.tpf.co2.s, 'APPROACHING');
  assert.ok(Number.isInteger(first.tpf.co2.eta) && first.tpf.co2.eta <= 600);
});

test('warm start: last 30 min of recordings; TPF ready once the device updates', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-svc-'));
  const lines = [];
  for (let sec = -2400; sec <= -5; sec += 5) {
    const r = { pm25: 10, pm10: 15, co2: 650, temperature: 26, humidity: 50 };
    lines.push(JSON.stringify({ received_at_ms: T0 + sec * S, kind: 'sensors', sensors: { ...r, counter: 5000 + sec / 5 }, state: { ...r, fan: false, mist: false, mode: 'SMART' } }));
  }
  lines.splice(10, 0, '{not json');
  fs.writeFileSync(svc.recordingFile(dir, DEVICE, T0), `${lines.join('\n')}\n`);
  const h = harness({ dir });
  assert.equal(h.service.history.length, 360);
  assert.match(h.logs[0], /warm_start_events=360 skipped_lines=1 targets=forecast_shadow history=off$/);
  h.upload(0, 4999); // baseline snapshot (same counter as the last recording)
  h.upload(5, 5000); // first device update
  await h.tickAt(5);
  const first = h.shadowWrites()[0];
  assert.equal(first.tpf.pm25.s, 'CLEAR');
  assert.equal(first.reason, 'PM clear');
});

test('policy state persists across a restart', async () => {
  const h = harness();
  for (let sec = 0; sec <= 30; sec += 5) { h.upload(sec, 100 + sec / 5); await h.tickAt(sec); }
  await h.service.stop();
  const saved = JSON.parse(fs.readFileSync(path.join(h.dir, `${DEVICE}-policy-state.json`), 'utf8'));
  assert.deepEqual(saved, h.service.policyState);
  assert.deepEqual(harness({ dir: h.dir }).service.policyState, saved);
});

test('reboot end-to-end: warm-up zeros recorded but never read as clean air', async () => {
  // PM 80 (above the new action 60; P2 used 60 against the old action 35).
  const h = harness();
  for (let sec = 0; sec <= 300; sec += 5) { h.upload(sec, 900 + sec / 5, { pm25: 80, pm10: 90 }); await h.tickAt(sec); }
  for (let sec = 305; sec <= 420; sec += 5) {
    const warm = sec < 335;
    h.upload(sec, (sec - 300) / 5, warm ? { pm1: 0, pm25: 0, pm10: 0, co2: 0, temperature: 0, humidity: 0 } : { pm25: 80, pm10: 90 });
    await h.tickAt(sec);
  }
  const warmLines = compareLines(h).filter((c) => c.t >= T0 + 305 * S && c.t < T0 + 335 * S);
  assert.ok(warmLines.length >= 5 && warmLines.every((c) => c.pm25 === null && c.co2 === null && c.humidity === null));
  const at330 = h.shadowWrites().filter((v) => v.calculated_at <= T0 + 330 * S).at(-1);
  assert.equal(at330.fan, true); // fan stayed ON through the zeros
  assert.notEqual(h.service.evaluate().payload.tpf.pm25.s, 'CLEAR');
  assert.equal(readJsonl(svc.recordingFile(h.dir, DEVICE, T0)).length, 2 * (61 + 24));
});

test('warming up holds the service\'s own last fan, never the device\'s (ECO: fan ON); compare line fields', async () => {
  for (const fan of [true, false]) {
    const h = harness();
    h.upload(0, 100, {}, { fan, mode: fan ? 'ECO' : 'SMART' });
    h.upload(5, 101, {}, { fan, mode: fan ? 'ECO' : 'SMART' });
    await h.tickAt(5);
    const v = h.shadowWrites()[0];
    assert.deepEqual([v.fan, v.mist, v.reason], [false, false, 'service warming up']); // no policy state -> OFF
    const line = compareLines(h)[0];
    assert.deepEqual([line.device_mode, line.device_fan, line.device_mist, line.shadow_fan, line.mode], [fan ? 'ECO' : 'SMART', fan, false, false, 'shadow']);
    assert.deepEqual(Object.keys(line), ['t', 'mode', 'shadow_fan', 'shadow_mist', 'reason', 'device_mode', 'device_fan', 'device_mist',
      'device_update_seen', 'pm25', 'co2', 'humidity', 'tpf', 'alerts', 'reasons', 'model']);
    assert.deepEqual(line.model, { status: 'off', fc: null, cause: null });
    assert.deepEqual(Object.keys(line.tpf.pm25), ['status', 'eta_s', 'confidence', 'current', 'samples_used']);
  }
  // A persisted policy fan ON is held through warm-up whatever the device reports.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-svc-'));
  fs.writeFileSync(path.join(dir, `${DEVICE}-policy-state.json`), JSON.stringify({ fan: true, mist: false, fan_changed_ms: T0 - 900 * S }));
  const h = harness({ dir });
  h.upload(0, 100, {}, { fan: false });
  h.upload(5, 101, {}, { fan: false });
  await h.tickAt(5);
  assert.deepEqual([h.shadowWrites()[0].fan, h.shadowWrites()[0].reason], [true, 'service warming up']);
});

test('regression (2 Dec live run): replay of the reconnect window with SMART echo -> at most 1 fan switch', async () => {
  // Real recorded sensor/state events (test/fixtures/live-2dec-reconnect.json). The unit was offline
  // ~1300 s, came back, and in SMART followed forecast/fan. Before the fix the service held the device's
  // echo of its own forecast while warming up: 36 relay switches in ~3 min. This replay against the old
  // decision.js gives 7 switches in the window (fail); the fix gives at most 1. The device's state.fan is
  // replaced by the echo of the live forecast, as the flashed ESP1 does in SMART.
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'live-2dec-reconnect.json'), 'utf8'));
  const rtdb = fakeRtdb();
  const clock = { t: fx.service_started_ms };
  const liveFan = []; // [t, fan] of every forecast write
  const set = rtdb.set.bind(rtdb);
  rtdb.set = (p, v) => { if (p === LIVE) liveFan.push([clock.t, v.fan]); return set(p, v); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-svc-'));
  const service = svc.createService({ deviceId: DEVICE, rtdb, mode: 'live', now: () => clock.t, recordingsDir: dir, profilesDoc, log: () => {} });
  const events = fx.events.filter((e) => e.received_at_ms >= fx.service_started_ms);
  const before = fx.events.filter((e) => e.received_at_ms < fx.service_started_ms).at(-1);
  service.start({ timers: false });
  rtdb.emit(`devices/${DEVICE}/sensors`, before.sensors); // snapshots delivered on attach
  rtdb.emit(`devices/${DEVICE}/state`, before.state);
  // The unit applies a forecast change on its next 5 s cycle: its state.fan reflects writes >= 5 s old.
  const echo = (t, recorded) => { const w = liveFan.filter(([wt]) => wt <= t - 5 * S).at(-1); return w ? w[1] : recorded; };
  const end = fx.first_update_ms + 300 * S;
  let i = 0;
  for (let t = fx.service_started_ms; t <= end; t += 5 * S) {
    for (; i < events.length && events[i].received_at_ms <= t; i += 1) {
      const e = events[i];
      clock.t = e.received_at_ms;
      if (e.kind === 'sensors') rtdb.emit(`devices/${DEVICE}/sensors`, e.sensors);
      else rtdb.emit(`devices/${DEVICE}/state`, { ...e.state, fan: echo(e.received_at_ms, e.state.fan) });
    }
    clock.t = t;
    await service.tick();
  }
  const lines = readJsonl(path.join(dir, `${DEVICE}-shadow-compare.jsonl`)).filter((l) => l.t >= fx.first_update_ms && l.t <= end);
  assert.ok(lines.length >= 55, `lines ${lines.length}`);
  const switches = lines.slice(1).filter((l, k) => l.shadow_fan !== lines[k].shadow_fan).length;
  assert.ok(switches <= 1, `fan switches in the reconnect window: ${switches}`);
  const writes = liveFan.filter(([t]) => t >= fx.first_update_ms && t <= end).map(([, f]) => f);
  assert.ok(writes.slice(1).filter((f, k) => f !== writes[k]).length <= 1);
  assert.ok(lines.some((l) => l.reason === 'service warming up'));
  assert.ok(lines.every((l) => l.device_update_seen === true));
});

test('failed writes are reported and retried on the next evaluation', async () => {
  const rtdb = fakeRtdb({ fail: true });
  const h = harness({ rtdb });
  h.upload(0, 100);
  await h.tickAt(0);
  assert.equal(h.service.lastWriteResult, 'fail(PERMISSION_DENIED)');
  rtdb.fail = false;
  h.upload(5, 101);
  await h.tickAt(5);
  assert.equal(rtdb.writes.length, 1);
  assert.equal(h.service.lastWriteResult, 'ok');
});

test('shutdown (shadow): listeners removed, final fan/mist OFF record, state flushed', async () => {
  const h = harness();
  h.upload(0, 100);
  await h.tickAt(0);
  h.clock.t = T0 + 7 * S;
  await h.service.stop();
  assert.equal(h.rtdb.listeners.size, 0);
  assert.deepEqual(h.rtdb.writes.at(-1), {
    path: SHADOW, value: { fan: false, mist: false, calculated_at: T0 + 7 * S, alerts: [], reason: 'service stopping', v: POLICY_VERSION },
  });
  assert.ok(fs.existsSync(path.join(h.dir, `${DEVICE}-policy-state.json`)));
  assert.match(h.logs.at(-1), /prediction service stopped mode=shadow write=ok/);
});

test('status and log lines carry state words only (no payload, no URLs, no credentials)', async () => {
  const h = harness();
  h.upload(0, 100);
  h.upload(5, 101);
  await h.tickAt(5);
  assert.match(h.service.statusLine(), /^status mode=shadow device=fresh last_counter=101 fan=OFF mist=OFF write=ok history=off model=off$/);
  for (const l of h.logs) assert.doesNotMatch(l, /https?:|firebaseio|private_key|\{/);
});

test('stop file: polls STOP-<id>, runs shutdown write to active paths, deletes stop file, triggers onStop', async () => {
  for (const mode of ['shadow', 'live']) {
    const rtdb = fakeRtdb();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-stop-'));
    const clock = { t: T0 };
    const logs = [];
    let stopCalled = 0;
    const service = svc.createService({
      deviceId: DEVICE,
      rtdb,
      mode,
      now: () => clock.t,
      recordingsDir: dir,
      profilesDoc,
      log: (l) => logs.push(l),
      onStop: () => { stopCalled += 1; },
    });
    service.start({ timers: false });
    const stopFile = path.join(dir, `STOP-${DEVICE}`);
    fs.writeFileSync(stopFile, '');
    await service.tick();
    assert.equal(stopCalled, 1);

    // Without onStop (direct tick shutdown), stop() runs, writes final payload to all active paths, and deletes STOP-<id>.
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-stop-direct-'));
    const rtdb2 = fakeRtdb();
    const logs2 = [];
    const service2 = svc.createService({
      deviceId: DEVICE,
      rtdb: rtdb2,
      mode,
      now: () => clock.t,
      recordingsDir: dir2,
      profilesDoc,
      log: (l) => logs2.push(l),
    });
    service2.start({ timers: false });
    const stopFile2 = path.join(dir2, `STOP-${DEVICE}`);
    fs.writeFileSync(stopFile2, '');
    clock.t = T0 + 15 * S;
    await service2.tick();
    assert.equal(fs.existsSync(stopFile2), false);
    assert.equal(rtdb2.listeners.size, 0);
    const expectedPaths = mode === 'live' ? [LIVE, SHADOW] : [SHADOW];
    assert.deepEqual(rtdb2.writes.map((w) => w.path), expectedPaths);
    for (const w of rtdb2.writes) {
      assert.deepEqual(w.value, { fan: false, mist: false, calculated_at: T0 + 15 * S, alerts: [], reason: 'service stopping', v: POLICY_VERSION });
    }
    assert.match(logs2.at(-1), new RegExp(`prediction service stopped mode=${mode} write=ok`));
  }
});

// --- Firestore history (FINAL-2) ---

function fakeHistoryStore() {
  return {
    docs: new Map(), fail: false, attempts: 0,
    set(p, value) {
      this.attempts += 1;
      if (this.fail) return Promise.reject(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
      this.docs.set(p, JSON.parse(JSON.stringify(value)));
      return Promise.resolve();
    },
  };
}

function historyHarness(store, opts = {}) {
  const rtdb = fakeRtdb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-svc-'));
  const clock = { t: T0 };
  const logs = [];
  const service = svc.createService({ deviceId: DEVICE, rtdb, mode: 'shadow', now: () => clock.t, recordingsDir: dir, profilesDoc, log: (l) => logs.push(l), historyStore: store, ...opts });
  service.start({ timers: false });
  const upload = (sec, counter, values = {}) => {
    clock.t = T0 + sec * S;
    const reading = { pm1: 6, pm25: 10, pm10: 15, co2: 650, temperature: 26, humidity: 50, mq135_raw: 1800, ...values };
    rtdb.emit(`devices/${DEVICE}/sensors`, { ...reading, counter, timestamp: 123456 });
    rtdb.emit(`devices/${DEVICE}/state`, { ...reading, fan: sec >= 30 && sec < 60, mist: false, mode: 'SMART', last_updated: 123456 });
  };
  const tickAt = async (sec) => { clock.t = T0 + sec * S; await service.tick(); };
  return { service, clock, logs, upload, tickAt, dir };
}

test('history: one doc per completed minute at devices/<id>/history/<bucket_start_ms>, written 5 s after the minute', async () => {
  const store = fakeHistoryStore();
  const h = historyHarness(store);
  assert.match(h.logs[0], / history=on$/);
  for (let sec = 0; sec <= 125; sec += 5) {
    h.upload(sec, 100 + sec / 5, { pm25: sec < 60 ? 20 : 40, pm10: sec < 60 ? 30 : 50 });
    await h.tickAt(sec);
    if (sec === 60) assert.equal(store.docs.size, 0, 'minute 0 is written only 5 s after it ends');
    if (sec === 65) assert.deepEqual([...store.docs.keys()], [`devices/${DEVICE}/history/${T0}`]);
  }
  assert.deepEqual([...store.docs.keys()], [`devices/${DEVICE}/history/${T0}`, `devices/${DEVICE}/history/${T0 + 60000}`]);
  const m0 = store.docs.get(`devices/${DEVICE}/history/${T0}`);
  assert.deepEqual(m0, {
    timestamp: T0, pm1: 6, pm25: 20, pm10: 30, co2: 650, temperature: 26, humidity: 50, pm25_max: 20, pm10_max: 30,
    aqi_in: 33, aqi_in_category: 'Good', fan_on_fraction: 0.5, mist_on_fraction: 0, pm_excluded_fraction: 0,
    samples: 12, source: 'prediction-service',
  });
  assert.equal(typeof m0.timestamp, 'number');
  assert.equal(store.docs.get(`devices/${DEVICE}/history/${T0 + 60000}`).pm25, 40);
  assert.match(h.service.statusLine(), / history=ok model=off$/);
  // Re-ticking writes nothing new (each minute is queued once); stop flushes the partial last minute.
  const before = store.attempts;
  await h.tickAt(126);
  assert.equal(store.attempts, before);
  await h.service.stop();
  assert.ok(store.docs.has(`devices/${DEVICE}/history/${T0 + 120000}`));
  assert.equal(store.docs.get(`devices/${DEVICE}/history/${T0 + 120000}`).samples, 2);
});

test('history: failed writes are logged once per failure and retried until they succeed', async () => {
  const store = fakeHistoryStore();
  store.fail = true;
  const h = historyHarness(store);
  for (let sec = 0; sec <= 70; sec += 5) { h.upload(sec, 100 + sec / 5); await h.tickAt(sec); }
  const fails = h.logs.filter((l) => l.startsWith('history_write_fail'));
  assert.deepEqual(fails, [`history_write_fail bucket=${T0} code=unavailable`, `history_write_fail bucket=${T0} code=unavailable`]);
  assert.match(h.service.statusLine(), / history=pending\(1\) model=off$/);
  assert.ok(h.logs.every((l) => !/http|key|secret|pm25/i.test(l)));
  store.fail = false;
  h.upload(75, 115);
  await h.tickAt(75);
  assert.ok(store.docs.has(`devices/${DEVICE}/history/${T0}`));
  assert.match(h.service.statusLine(), / history=ok model=off$/);
});

test('history: without a store the service writes no history (history=off)', async () => {
  const h = historyHarness(null);
  assert.match(h.logs[0], / history=off$/);
  for (let sec = 0; sec <= 70; sec += 5) { h.upload(sec, 100 + sec / 5); await h.tickAt(sec); }
  assert.match(h.service.statusLine(), / history=off model=off$/);
});

// --- P3: forecast model through the AI client (fake client; the real sidecar is tested in ai-client.test.js) ---

// A fake ai-client: answers every request at once with answerFor(body); fresh for 120 s like the real one.
function fakeAi(clock, answerFor) {
  let result = null;
  const bodies = [];
  let last = null;
  return {
    bodies, started: 0, stopped: 0, enabled: true,
    start() { this.started += 1; },
    stop() { this.stopped += 1; },
    request(build) {
      if (!this.enabled || (last !== null && clock.t - last < 60000)) return false;
      last = clock.t;
      const body = build();
      bodies.push(body);
      const a = answerFor(body);
      if (a) result = { at: clock.t, ...a };
      return true;
    },
    fresh(t = clock.t) { return result && t - result.at <= 120000 ? result : null; },
    status(t = clock.t) { return this.fresh(t) ? 'fresh' : 'stale'; },
  };
}
const MODEL_HIGH = {
  forecast: { h10: { p10: 50, p50: 66, p90: 80 }, h30: { p10: 55, p50: 74, p90: 95 }, h60: { p10: 40, p50: 60, p90: 90 }, minutes_to_alert: 8, trend: 'rising' },
  cause: { label: 'cooking', uncertain: false },
};

function modelHarness(answerFor, opts = {}) {
  const rtdb = fakeRtdb();
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'pura-svc-'));
  const clock = { t: T0 };
  const logs = [];
  const aiClient = fakeAi(clock, answerFor);
  const service = svc.createService({ deviceId: DEVICE, rtdb, mode: 'shadow', now: () => clock.t, recordingsDir: dir, profilesDoc, log: (l) => logs.push(l), aiClient });
  service.start({ timers: false });
  const upload = (sec, counter, values = {}, state = {}) => {
    clock.t = T0 + sec * S;
    const reading = { pm1: 6, pm25: 10, pm10: 15, co2: 650, temperature: 26, humidity: 50, mq135_raw: 1800, ...values };
    rtdb.emit(`devices/${DEVICE}/sensors`, { ...reading, counter, timestamp: 123456 });
    rtdb.emit(`devices/${DEVICE}/state`, { ...reading, fan: false, mist: false, mode: 'SMART', last_updated: 123456, ...state });
  };
  const tickAt = async (sec) => { clock.t = T0 + sec * S; await service.tick(); };
  const shadowWrites = () => rtdb.writes.filter((w) => w.path === SHADOW).map((w) => w.value);
  return { service, rtdb, dir, clock, logs, aiClient, upload, tickAt, shadowWrites };
}

test('model: a fresh high forecast starts the fan early (PM 45 < action 60) after K evaluations; fc and cause in the payload', async () => {
  const h = modelHarness(() => MODEL_HIGH);
  assert.equal(h.aiClient.started, 1);
  for (let sec = 0; sec <= 180; sec += 5) { h.upload(sec, 100 + sec / 5, { pm25: 45, pm10: 60 }); await h.tickAt(sec); }
  const w = h.shadowWrites();
  const on = w.find((v) => v.fan);
  assert.ok(on, 'fan never turned on');
  assert.equal(on.reason, 'fan on: forecast 10 min: 66');
  assert.deepEqual(on.fc, { p10_10: 50, p50_10: 66, p50_30: 74, p90_30: 95, p50_60: 60, tta_min: 8 });
  assert.equal(on.cause, 'cooking');
  assert.deepEqual(Object.keys(on).sort(), PAYLOAD_KEYS);
  assert.ok(Buffer.byteLength(JSON.stringify(on)) <= svc.MAX_PAYLOAD_BYTES);
  // Requests: at most one per 60 s, carrying cleaned samples on the receipt clock.
  const times = h.aiClient.bodies.map((b) => (b.now_ms - T0) / S);
  assert.ok(times.every((t, i) => i === 0 || t - times[i - 1] >= 60), times.join(','));
  const last = h.aiClient.bodies.at(-1);
  assert.equal(last.alert_aqi, 100);
  assert.deepEqual(Object.keys(last.history[0]), ['ts_ms', 'pm25', 'pm10', 'pm1', 'co2', 'temperature', 'humidity']);
  assert.ok(compareLines(h).some((l) => l.model.status === 'fresh' && l.model.cause === 'cooking'));
  assert.match(h.service.statusLine(), / model=fresh$/);
  await h.service.stop();
  assert.equal(h.aiClient.stopped, 1);
});

test('model: a stale answer (> 120 s) is ignored -> TPF only, fc null, reason "model unavailable"', async () => {
  const h = modelHarness(() => MODEL_HIGH);
  h.upload(0, 100); await h.tickAt(0);
  h.aiClient.enabled = false; // no new answers after the first
  for (let sec = 5; sec <= 200; sec += 5) { h.upload(sec, 100 + sec / 5); await h.tickAt(sec); }
  const lines = compareLines(h);
  const at = (sec) => lines.find((l) => l.t === T0 + sec * S);
  assert.equal(at(120).model.status, 'fresh');
  assert.equal(at(125).model.status, 'unavailable');
  assert.equal(at(125).model.fc, null);
  assert.ok(at(125).reasons.includes('model unavailable: TPF only'));
  const last = h.shadowWrites().at(-1);
  assert.deepEqual([last.fc, last.cause, last.fan, last.reason], [null, null, false, 'PM clear, model unavailable']);
});

test('model: mist-contaminated and reboot warm-up PM go to the model as null', async () => {
  const h = modelHarness(() => null);
  for (let sec = 0; sec <= 30; sec += 5) h.upload(sec, 100 + sec / 5, { pm25: 80, pm10: 90 }, { mist: sec >= 15 && sec <= 20 });
  const body = svc.modelRequest(require('../ingest-clean').cleanSamples(h.service.history).samples, T0 + 30 * S);
  const pm = body.history.map((r) => r.pm25);
  assert.deepEqual(pm, [80, 80, 80, null, null, null, null]); // mist at 15-20 s, then the settle period
  assert.ok(body.history.every((r) => r.co2 === 650));
});

test('model: regression replay of the 2 Dec reconnect with a model that flips high/low every answer -> at most 1 fan switch', async () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'live-2dec-reconnect.json'), 'utf8'));
  const rtdb = fakeRtdb();
  const clock = { t: fx.service_started_ms };
  const liveFan = [];
  const set = rtdb.set.bind(rtdb);
  rtdb.set = (p, v) => { if (p === LIVE) liveFan.push([clock.t, v.fan]); return set(p, v); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-svc-'));
  let flip = false;
  const aiClient = fakeAi(clock, () => { flip = !flip; return flip ? MODEL_HIGH : { forecast: { ...MODEL_HIGH.forecast, h10: { p10: 1, p50: 5, p90: 9 }, h30: { p10: 1, p50: 5, p90: 9 }, trend: 'falling' }, cause: null }; });
  const service = svc.createService({ deviceId: DEVICE, rtdb, mode: 'live', now: () => clock.t, recordingsDir: dir, profilesDoc, log: () => {}, aiClient });
  const events = fx.events.filter((e) => e.received_at_ms >= fx.service_started_ms);
  const before = fx.events.filter((e) => e.received_at_ms < fx.service_started_ms).at(-1);
  service.start({ timers: false });
  rtdb.emit(`devices/${DEVICE}/sensors`, before.sensors);
  rtdb.emit(`devices/${DEVICE}/state`, before.state);
  const echo = (t, recorded) => { const w = liveFan.filter(([wt]) => wt <= t - 5 * S).at(-1); return w ? w[1] : recorded; };
  const end = fx.first_update_ms + 300 * S;
  let i = 0;
  for (let t = fx.service_started_ms; t <= end; t += 5 * S) {
    for (; i < events.length && events[i].received_at_ms <= t; i += 1) {
      const e = events[i];
      clock.t = e.received_at_ms;
      if (e.kind === 'sensors') rtdb.emit(`devices/${DEVICE}/sensors`, e.sensors);
      else rtdb.emit(`devices/${DEVICE}/state`, { ...e.state, fan: echo(e.received_at_ms, e.state.fan) });
    }
    clock.t = t;
    await service.tick();
  }
  const lines = readJsonl(path.join(dir, `${DEVICE}-shadow-compare.jsonl`)).filter((l) => l.t >= fx.first_update_ms && l.t <= end);
  assert.ok(lines.length >= 55);
  const switches = lines.slice(1).filter((l, k) => l.shadow_fan !== lines[k].shadow_fan).length;
  assert.ok(switches <= 1, `fan switches in the reconnect window: ${switches}`);
  assert.ok(aiClient.bodies.length >= 4);
});

test('CLI flags: --no-model and --no-history parse; still refused without approvals', () => {
  const a = svc.parseArgs(['--device', DEVICE, '--shadow', '--i-approve-shadow-write', '--no-model', '--no-history']);
  assert.deepEqual([a.model, a.history], [false, false]);
  assert.deepEqual(svc.checkStart(a, profilesDoc), { mode: 'shadow', profile: 'home' });
  assert.ok(svc.checkStart(svc.parseArgs(['--device', DEVICE, '--shadow', '--no-history']), profilesDoc).refuse);
  const d = svc.parseArgs(['--device', DEVICE, '--shadow', '--i-approve-shadow-write']);
  assert.deepEqual([d.model, d.history], [true, true]);
});
