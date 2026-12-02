'use strict';
// Firestore history buckets (history.js) and the backfill script. Offline: synthetic events, fake store,
// temp directories. Nothing here loads Firebase.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const hist = require('../history');
const { cleanSamples } = require('../ingest-clean');
const backfill = require('../scripts/backfill-history');

const T0 = Date.UTC(2026, 11, 2, 12); // minute-aligned
const S = 1000;
const DEVICE = 'TEST-001';

// One ESP1 upload every 5 s: sensors and state in one recorded event.
function event(sec, counter, values = {}, state = {}) {
  const reading = { pm1: 6, pm25: 20, pm10: 30, co2: 600, temperature: 25, humidity: 50, ...values };
  return {
    received_at_ms: T0 + sec * S, kind: 'sensors', sensors: { ...reading, counter },
    state: { ...reading, fan: false, mist: false, mode: 'SMART', ...state },
  };
}

test('allow-list: exactly devices/<id>/history/<numeric id>; everything else throws before I/O', () => {
  const store = { calls: 0, set() { this.calls += 1; return Promise.resolve(); } };
  assert.equal(hist.HISTORY_WRITE_PATH, 'devices/<id>/history/<numeric id>');
  assert.equal(hist.historyPathAllowed(DEVICE, `devices/${DEVICE}/history/${T0}`), true);
  for (const p of [
    `devices/${DEVICE}/history/abc`, `devices/${DEVICE}/history/${T0}x`, `devices/${DEVICE}/history/-1`, `devices/${DEVICE}/history/1.5`,
    `devices/${DEVICE}/history/${T0}/x`, `devices/${DEVICE}/history`, `devices/${DEVICE}`, 'devices/TEST-002/history/1',
    `users/uid/devices/${DEVICE}`, `devices/${DEVICE}/forecast/1`, `devices/../history/1`, '', null,
    `devices/${DEVICE}/history/12345678901234567`,
  ]) {
    assert.equal(hist.historyPathAllowed(DEVICE, p), false, String(p));
    assert.throws(() => hist.writeHistoryGuarded(store, DEVICE, p, {}), /write refused/, String(p));
  }
  assert.throws(() => hist.writeHistoryGuarded(store, '../x', `devices/../x/history/1`, {}), /write refused/);
  assert.equal(store.calls, 0);
});

test('history.js source: one set() call, inside the adapter; the guard precedes it', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'history.js'), 'utf8');
  // store.set() in the guard, db.doc().set() in the adapter, and the in-memory Map groups.set()
  assert.deepEqual(source.match(/[a-zA-Z_)]+\.set\s*\(/g), ['store.set(', 'docPath).set(', 'groups.set(']);
  assert.match(source, /function writeHistoryGuarded\(store, deviceId, docPath, data\) \{\r?\n  if \(!historyPathAllowed\(deviceId, docPath\)\) throw/);
  for (const forbidden of [/\.update\s*\(/, /\.delete\s*\(/, /\.add\s*\(/, /\.batch\s*\(/, /\.collection\s*\(/]) {
    assert.doesNotMatch(source, forbidden, String(forbidden));
  }
});

test('deterministic ids: bucket start in epoch ms, independent of sample order', () => {
  assert.equal(hist.bucketStart(T0 + 59999), T0);
  assert.equal(hist.bucketStart(T0 + 60000), T0 + 60000);
  assert.equal(hist.historyDocPath(DEVICE, T0), `devices/${DEVICE}/history/${T0}`);
  const events = Array.from({ length: 24 }, (_, k) => event(k * 5, 100 + k));
  const a = hist.buildBuckets(cleanSamples(events).samples);
  const b = hist.buildBuckets(cleanSamples([...events].reverse()).samples);
  assert.deepEqual(a, b);
  assert.deepEqual(a.map((d) => d.timestamp), [T0, T0 + 60000]);
});

test('aggregation: clean samples only - mist-contaminated PM and reboot zeros are excluded', () => {
  const events = [];
  // Minute 0: 6 normal uploads (PM2.5 20), then mist ON for 6 uploads with inflated PM (PM2.5 200).
  for (let k = 0; k < 6; k += 1) events.push(event(k * 5, 100 + k));
  for (let k = 6; k < 12; k += 1) events.push(event(k * 5, 100 + k, { pm25: 200, pm10: 250, humidity: 80 }, { mist: true }));
  // Minute 1: mist off but within settle_s (120 s): still contaminated -> PM excluded entirely.
  for (let k = 12; k < 24; k += 1) events.push(event(k * 5, 100 + k, { pm25: 150 }));
  // Minute 5: reboot (counter drops to 1): PM zeros and SCD zeros during warm-up are not clean air.
  for (let k = 0; k < 12; k += 1) {
    const warm = k < 4;
    events.push(event(300 + k * 5, 1 + k, warm ? { pm1: 0, pm25: 0, pm10: 0, co2: 0, temperature: 0, humidity: 0 } : { pm25: 40, pm10: 60 }));
  }
  const docs = hist.buildBuckets(cleanSamples(events, { settle_s: 120 }).samples);
  const byMin = Object.fromEntries(docs.map((d) => [(d.timestamp - T0) / 60000, d]));
  assert.deepEqual(Object.keys(byMin).map(Number), [0, 1, 5]); // minutes without samples have no doc

  assert.equal(byMin[0].samples, 12);
  assert.equal(byMin[0].pm25, 20); // the 6 mist samples (200) are excluded
  assert.equal(byMin[0].pm25_max, 20);
  assert.equal(byMin[0].pm_excluded_fraction, 0.5);
  assert.equal(byMin[0].humidity, 65); // SCD fields average every sample: (6*50 + 6*80) / 12
  assert.equal(byMin[0].mist_on_fraction, 0.5);
  assert.deepEqual([byMin[0].aqi_in, byMin[0].aqi_in_category], [33, 'Good']);

  assert.deepEqual([byMin[1].pm25, byMin[1].pm10, byMin[1].pm25_max, byMin[1].aqi_in, byMin[1].aqi_in_category], [null, null, null, null, null]);
  assert.equal(byMin[1].pm_excluded_fraction, 1);
  assert.equal(byMin[1].co2, 600);

  // Reboot minute: zeros are nulled by ingest-clean (warm-up), so the averages are the real 40 / 60.
  assert.equal(byMin[5].pm25, 40);
  assert.equal(byMin[5].pm10, 60);
  assert.equal(byMin[5].co2, 600);
  assert.ok(byMin[5].pm_excluded_fraction > 0);
  for (const d of docs) {
    assert.equal(typeof d.timestamp, 'number');
    assert.equal(d.source, 'prediction-service');
    assert.deepEqual(Object.keys(d), ['timestamp', 'pm1', 'pm25', 'pm10', 'co2', 'temperature', 'humidity', 'pm25_max', 'pm10_max',
      'aqi_in', 'aqi_in_category', 'fan_on_fraction', 'mist_on_fraction', 'pm_excluded_fraction', 'samples', 'source']);
  }
});

function recordingsDir(events) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pura-backfill-'));
  fs.writeFileSync(path.join(dir, `${DEVICE}-2026-12-02.jsonl`), `${events.map((e) => JSON.stringify(e)).join('\n')}\n{corrupt\n`);
  fs.writeFileSync(path.join(dir, 'TEST-002-2026-12-02.jsonl'), `${JSON.stringify(event(0, 5))}\n`); // other device: ignored
  fs.writeFileSync(path.join(dir, `${DEVICE}-shadow-compare.jsonl`), '{"t":1}\n'); // not an event recording
  return dir;
}

test('backfill dry run: prints the count and the first 3 docs only; never loads Firebase', async () => {
  const dir = recordingsDir(Array.from({ length: 60 }, (_, k) => event(k * 5, 100 + k))); // 5 minutes
  const lines = [];
  const code = await backfill.main(['--device', DEVICE, '--dry-run', '--recordings', dir], { log: (l) => lines.push(l), err: (l) => lines.push(l) });
  assert.equal(code, 0);
  assert.match(lines[0], /^backfill device=TEST-001 files=1 events=60 skipped_lines=1 samples=60 docs=5 first=2026-12-02T12:00:00\.000Z last=2026-12-02T12:04:00\.000Z$/);
  assert.equal(lines.length, 1 + 3 + 1);
  assert.match(lines[1], new RegExp(`^devices/${DEVICE}/history/${T0} \\{"timestamp":${T0},`));
  assert.equal(lines.at(-1), 'dry run: nothing written');
  const loaded = Object.keys(require.cache).filter((k) => /[\\/](firebase\.js|firebase-admin[\\/])/.test(k));
  assert.deepEqual(loaded, []);
});

test('backfill write: guarded, idempotent (same ids and docs on a re-run), failures counted', async () => {
  const dir = recordingsDir(Array.from({ length: 36 }, (_, k) => event(k * 5, 100 + k))); // 3 minutes
  const store = { docs: new Map(), failOn: null, set(p, v) {
    if (p === this.failOn) return Promise.reject(Object.assign(new Error('x'), { code: 'unavailable' }));
    this.docs.set(p, JSON.stringify(v)); return Promise.resolve();
  } };
  const lines = [];
  const argv = ['--device', DEVICE, backfill.APPROVE, '--recordings', dir];
  assert.equal(await backfill.main(argv, { store, log: (l) => lines.push(l) }), 0);
  assert.deepEqual([...store.docs.keys()], [0, 1, 2].map((m) => `devices/${DEVICE}/history/${T0 + m * 60000}`));
  assert.equal(lines.at(-1), 'backfill done written=3 failed=0');
  const first = new Map(store.docs);
  assert.equal(await backfill.main(argv, { store, log: () => {} }), 0);
  assert.deepEqual(store.docs, first);
  store.failOn = `devices/${DEVICE}/history/${T0 + 60000}`;
  const lines2 = [];
  assert.equal(await backfill.main(argv, { store, log: (l) => lines2.push(l) }), 1);
  assert.ok(lines2.includes(`history_write_fail bucket=${T0 + 60000} code=unavailable`));
  assert.equal(lines2.at(-1), 'backfill done written=2 failed=1');
});

test('backfill CLI refusals: no device, no mode, both modes, unknown flag (exit 2)', () => {
  const script = path.join(__dirname, '..', 'scripts', 'backfill-history.js');
  for (const argv of [['--dry-run'], ['--device', DEVICE], ['--device', DEVICE, '--dry-run', backfill.APPROVE], ['--device', DEVICE, '--force']]) {
    const r = spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8' });
    assert.equal(r.status, 2, argv.join(' '));
    assert.equal(r.stdout, '');
  }
});
