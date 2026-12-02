'use strict';
// P2 shadow prediction service. Offline only: fake RTDB adapter, fake clock, temp directory.
// Nothing here loads Firebase or contacts a network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SERVICE = path.join(__dirname, '..', 'prediction-service.js');
const svc = require('../prediction-service');
const profilesDoc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'tpf-profiles.json'), 'utf8'));

const T0 = Date.UTC(2026, 11, 2, 12);
const S = 1000;
const DEVICE = 'TEST-001';
const SHADOW = `devices/${DEVICE}/forecast_shadow`;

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

function harness({ rtdb = fakeRtdb(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-shadow-')), start = true } = {}) {
  const clock = { t: T0 };
  const logs = [];
  const service = svc.createService({ deviceId: DEVICE, rtdb, now: () => clock.t, recordingsDir: dir, profilesDoc, log: (l) => logs.push(l) });
  if (start) service.start({ timers: false });
  // One ESP1 upload at `sec`: sensors then state (contract §1), received at the fake clock.
  const upload = (sec, counter, values = {}, state = {}) => {
    clock.t = T0 + sec * S;
    const reading = { pm1: 6, pm25: 10, pm10: 15, co2: 650, temperature: 26, humidity: 50, mq135_raw: 1800, ...values };
    rtdb.emit(`devices/${DEVICE}/sensors`, { ...reading, counter, timestamp: 123456 });
    rtdb.emit(`devices/${DEVICE}/state`, { ...reading, fan: false, mist: false, mode: 'SMART', last_updated: 123456, ...state });
  };
  const tickAt = async (sec) => { clock.t = T0 + sec * S; await service.tick(); };
  return { service, rtdb, dir, clock, logs, upload, tickAt };
}

const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('write-path guard: only devices/<id>/forecast_shadow is writable; everything else throws before I/O', () => {
  assert.deepEqual(svc.ALLOWED_WRITE_PATHS, ['devices/<id>/forecast_shadow']);
  const rtdb = fakeRtdb();
  for (const p of [
    `devices/${DEVICE}/forecast`, `devices/${DEVICE}/controls`, `devices/${DEVICE}/controls/mode`,
    `devices/${DEVICE}/sensors`, `devices/${DEVICE}/state`, `devices/${DEVICE}/status`,
    `device_access/uid/${DEVICE}`, `devices/${DEVICE}/forecast_shadow/fan`, 'devices/TEST-002/forecast_shadow',
    `devices/${DEVICE}`, '', `devices/${DEVICE}/forecast_shadow/../forecast`,
  ]) {
    assert.throws(() => svc.writeGuarded(rtdb, DEVICE, p, { fan: true }), /write refused/, p);
  }
  assert.throws(() => svc.writeGuarded(rtdb, '../x', 'devices/../x/forecast_shadow', {}), /write refused/);
  assert.equal(rtdb.writes.length, 0);
  svc.writeGuarded(rtdb, DEVICE, SHADOW, { fan: false });
  assert.deepEqual(rtdb.writes.map((w) => w.path), [SHADOW]);
  assert.equal(svc.shadowPath(DEVICE), SHADOW);
});

test('source guard: no live forecast write target, one set() call, read-only listeners, no Firestore', () => {
  const source = fs.readFileSync(SERVICE, 'utf8');
  for (const literal of ["/forecast'", '/forecast"', '/forecast`']) assert.equal(source.includes(literal), false, literal);
  assert.equal((source.match(/\.set\s*\(/g) || []).length, 2); // adapter set() + the guarded rtdb.set() call
  assert.match(source, /return rtdb\.set\(targetPath, value\);/);
  assert.match(source, /set\(refPath, value\) \{ return database\.ref\(refPath\)\.set\(value\); \}/);
  for (const forbidden of [/\.update\s*\(/, /\.remove\s*\(/, /\.push\s*\(\s*\)/, /\.transaction\s*\(/, /onDisconnect/, /firestore\s*[.(]/i, /\.setWithPriority/]) {
    assert.doesNotMatch(source, forbidden, String(forbidden));
  }
  // set() is reachable only through writeGuarded: every rtdb.set call site is inside writeGuarded.
  assert.deepEqual(source.match(/rtdb\.set\(/g), ['rtdb.set(']);
  assert.deepEqual(source.match(/\.on\('[a-z_]+'/g), [".on('value'"]);
  assert.deepEqual(source.match(/rtdb\.onValue\(`[^`]+`/g), ['rtdb.onValue(`devices/${deviceId}/sensors`', 'rtdb.onValue(`devices/${deviceId}/state`']);
});

test('requiring the module does not load Firebase', () => {
  const loaded = Object.keys(require.cache).filter((k) => /[\\/](firebase\.js|firebase-admin[\\/])/.test(k));
  assert.deepEqual(loaded, []);
});

test('CLI refuses to start without --device and --i-approve-shadow-write (exit 2, Firebase never loaded)', () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS|GCLOUD_PROJECT|GOOGLE_CLOUD_PROJECT)/.test(key)) delete env[key];
  for (const [args, message] of [
    [[], /--device <id> is required/],
    [['--i-approve-shadow-write'], /--device <id> is required/],
    [['--device', DEVICE], /pass --i-approve-shadow-write/],
    [['--device', 'bad/id', '--i-approve-shadow-write'], /--device <id> is required/],
  ]) {
    const run = spawnSync(process.execPath, [SERVICE, ...args], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, message);
    assert.equal(run.stdout, '');
  }
  assert.deepEqual(svc.parseArgs(['--device', DEVICE, '--i-approve-shadow-write']), { device: DEVICE, approved: true, profile: null, help: false });
});

test('30 s refresh cadence while nothing changes; payload booleans and fields', async () => {
  const h = harness();
  for (let sec = 0; sec <= 240; sec += 5) {
    h.upload(sec, 100 + sec / 5);
    await h.tickAt(sec);
  }
  const times = h.rtdb.writes.map((w) => (w.value.calculated_at - T0) / S);
  assert.deepEqual(times, [0, 30, 60, 90, 120, 150, 180, 210, 240]);
  for (const { path: p, value } of h.rtdb.writes) {
    assert.equal(p, SHADOW);
    assert.equal(typeof value.fan, 'boolean');
    assert.equal(typeof value.mist, 'boolean');
    assert.deepEqual(Object.keys(value).sort(), ['alerts', 'aqi_10min', 'aqi_30min', 'calculated_at', 'fan', 'mist', 'policy_version', 'profile', 'reasons', 'source', 'tpf'].sort());
    assert.equal(value.source, 'shadow');
    assert.equal(value.profile, 'home');
    assert.deepEqual(Object.keys(value.tpf), ['pm25', 'pm10', 'co2']);
    assert.deepEqual(Object.keys(value.tpf.pm25).sort(), ['confidence', 'eta_s', 'status']);
    assert.equal(value.fan, false);
  }
  // Cold start with a fresh device never forced the fan ON (F3): warming up, then normal.
  assert.match(h.rtdb.writes[0].value.reasons.join(), /service warming up/);
  assert.equal(h.rtdb.writes.at(-1).value.tpf.pm25.status, 'CLEAR');
  assert.equal(typeof h.rtdb.writes.at(-1).value.aqi_10min, 'number');
});

test('immediate write on a fan change: device data goes stale -> fail-safe fan ON, mist OFF', async () => {
  const h = harness();
  for (let sec = 0; sec <= 60; sec += 5) { h.upload(sec, 100 + sec / 5); await h.tickAt(sec); }
  // Uploads stop after 60 s. 120 s later (180 s) is still fresh; 185 s is stale.
  for (let sec = 65; sec <= 185; sec += 5) await h.tickAt(sec);
  const last = h.rtdb.writes.at(-1);
  assert.equal((last.value.calculated_at - T0) / S, 185); // written immediately, not at the 30 s mark (210 s)
  assert.deepEqual([last.value.fan, last.value.mist], [true, false]);
  assert.match(last.value.reasons.join(), /device data stale/);
  assert.match(h.service.statusLine(), /^status device=stale last_counter=112 fan=ON mist=OFF write=ok$/);
});

test('immediate write when an alert appears (CO2 ventilate), fan unchanged', async () => {
  const h = harness();
  let wrote = 0;
  for (let sec = 0; sec <= 600; sec += 5) {
    const co2 = sec < 300 ? 650 : 650 + (sec - 300) * 1.0; // +60 ppm/min from 300 s
    h.upload(sec, 100 + sec / 5, { co2 });
    await h.tickAt(sec);
    if (h.rtdb.writes.length !== wrote) wrote = h.rtdb.writes.length;
  }
  const firstAlert = h.rtdb.writes.find((w) => w.value.alerts.length > 0);
  assert.ok(firstAlert, 'a ventilate alert was published');
  assert.equal(firstAlert.value.alerts[0].type, 'ventilate');
  const sec = (firstAlert.value.calculated_at - T0) / S;
  assert.notEqual(sec % 30, 0, 'alert write did not wait for the 30 s refresh');
  assert.equal(firstAlert.value.fan, false);
});

test('warm start: only the last 30 min of recordings are loaded; TPF is ready at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-shadow-'));
  // 40 min of recorded uploads (every 5 s) ending 5 s before the restart, plus a corrupt line.
  const lines = [];
  for (let sec = -2400; sec <= -5; sec += 5) {
    const reading = { pm25: 10, pm10: 15, co2: 650, temperature: 26, humidity: 50 };
    lines.push(JSON.stringify({ received_at_ms: T0 + sec * S, kind: 'sensors', sensors: { ...reading, counter: 5000 + sec / 5 }, state: { ...reading, fan: false, mist: false, mode: 'SMART' } }));
  }
  lines.splice(10, 0, '{not json');
  fs.writeFileSync(svc.recordingFile(dir, DEVICE, T0), `${lines.join('\n')}\n`);
  const h = harness({ dir });
  assert.equal(h.service.history.length, 360); // (1800 - 5) / 5 + 1
  assert.ok(h.service.history.every((e) => e.received_at_ms >= T0 - svc.HISTORY_MS));
  assert.match(h.logs[0], /warm_start_events=360 skipped_lines=1 target=forecast_shadow/);
  h.upload(0, 6000);
  await h.tickAt(0);
  const first = h.rtdb.writes[0].value;
  assert.equal(first.tpf.pm25.status, 'CLEAR');
  assert.doesNotMatch(first.reasons.join(), /warming up/);
});

test('policy state persists across a restart', async () => {
  const h = harness();
  for (let sec = 0; sec <= 30; sec += 5) { h.upload(sec, 100 + sec / 5); await h.tickAt(sec); }
  await h.service.stop();
  const saved = JSON.parse(fs.readFileSync(path.join(h.dir, `${DEVICE}-policy-state.json`), 'utf8'));
  assert.deepEqual(saved, h.service.policyState);
  const again = harness({ dir: h.dir });
  assert.deepEqual(again.service.policyState, saved);
});

test('reboot end-to-end: warm-up zeros are recorded but never read as clean air', async () => {
  const h = harness();
  for (let sec = 0; sec <= 300; sec += 5) { h.upload(sec, 900 + sec / 5, { pm25: 60, pm10: 70 }); await h.tickAt(sec); }
  // Reboot at 305 s: counter restarts at 1; PM and SCD read 0 for 30 s.
  for (let sec = 305; sec <= 420; sec += 5) {
    const warm = sec < 335;
    h.upload(sec, (sec - 300) / 5, warm ? { pm1: 0, pm25: 0, pm10: 0, co2: 0, temperature: 0, humidity: 0 } : { pm25: 60, pm10: 70 });
    await h.tickAt(sec);
  }
  const compare = readJsonl(path.join(h.dir, `${DEVICE}-shadow-compare.jsonl`));
  const warmLines = compare.filter((c) => c.t >= T0 + 305 * S && c.t < T0 + 335 * S);
  assert.ok(warmLines.length >= 5 && warmLines.every((c) => c.pm25 === null && c.co2 === null && c.humidity === null));
  const at330 = h.rtdb.writes.filter((w) => w.value.calculated_at <= T0 + 330 * S).at(-1).value;
  assert.equal(at330.fan, true); // PM 60 > action 35 before the reboot: fan stayed ON through the zeros
  assert.notEqual(h.service.evaluate().payload.tpf.pm25.status, 'CLEAR');
  // Every received event was recorded (2 per upload).
  const recorded = readJsonl(svc.recordingFile(h.dir, DEVICE, T0));
  assert.equal(recorded.length, 2 * (61 + 24));
  assert.ok(recorded.every((e) => typeof e.received_at_ms === 'number' && ['sensors', 'state'].includes(e.kind)));
});

test('warming up holds the device fan (ECO: fan ON) instead of forcing it', async () => {
  for (const fan of [true, false]) {
    const h = harness();
    h.upload(0, 100, {}, { fan, mode: fan ? 'ECO' : 'SMART' });
    await h.tickAt(0);
    const v = h.rtdb.writes[0].value;
    assert.deepEqual([v.fan, v.mist], [fan, false]);
    assert.match(v.reasons.join(), /service warming up/);
    const line = readJsonl(path.join(h.dir, `${DEVICE}-shadow-compare.jsonl`))[0];
    assert.deepEqual([line.device_mode, line.device_fan, line.device_mist, line.shadow_fan], [fan ? 'ECO' : 'SMART', fan, false, fan]);
    assert.deepEqual(Object.keys(line), ['t', 'shadow_fan', 'shadow_mist', 'device_mode', 'device_fan', 'device_mist', 'pm25', 'co2', 'humidity', 'reasons']);
  }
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
  assert.equal(rtdb.writes.length, 1); // retried at once, not after 30 s
  assert.equal(h.service.lastWriteResult, 'ok');
});

test('shutdown: listeners removed, final fan/mist OFF shadow record, state flushed', async () => {
  const h = harness();
  h.upload(0, 100);
  await h.tickAt(0);
  h.clock.t = T0 + 7 * S;
  await h.service.stop();
  assert.equal(h.rtdb.listeners.size, 0);
  const last = h.rtdb.writes.at(-1);
  assert.equal(last.path, SHADOW);
  assert.deepEqual(last.value, {
    fan: false, mist: false, calculated_at: T0 + 7 * S, reasons: ['service stopping'],
    policy_version: require('../decision').POLICY_VERSION, profile: 'home', source: 'shadow',
  });
  assert.ok(fs.existsSync(path.join(h.dir, `${DEVICE}-policy-state.json`)));
  assert.match(h.logs.at(-1), /shadow service stopped write=ok/);
});

test('status line carries state words only (no payload, no URLs, no credentials)', async () => {
  const h = harness();
  h.upload(0, 100);
  await h.tickAt(0);
  const line = h.service.statusLine();
  assert.match(line, /^status device=fresh last_counter=100 fan=OFF mist=OFF write=ok$/);
  for (const l of h.logs) assert.doesNotMatch(l, /https?:|firebaseio|private_key|\{/);
});
