'use strict';
// Static and offline checks only. Nothing here starts the listener or contacts Firebase.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'sensor-recorder.js');
const source = fs.readFileSync(SCRIPT, 'utf8');

test('recorder source contains no database write/set/update/remove calls', () => {
  const forbidden = [
    /\.set\s*\(/, /\.update\s*\(/, /\.remove\s*\(/, /\.push\s*\(/, /\.transaction\s*\(/,
    /\.setWithPriority\s*\(/, /\.setPriority\s*\(/, /onDisconnect/, /\.delete\s*\(/,
    /\bwrite\w*\s*\(/i, /\.add\s*\(/, /\bcreate\s*\(/, /firestore/i, /\.runTransaction/,
  ];
  for (const pattern of forbidden) assert.doesNotMatch(source, pattern, `forbidden call in recorder: ${pattern}`);
  // The only database reference is the sensors node, and the only subscription is a value listener.
  const refs = source.match(/\.ref\s*\([^)]*\)/g) || [];
  assert.deepEqual(refs, ['.ref(`devices/${args.device}/sensors`)']);
  assert.deepEqual(source.match(/\.on\s*\(\s*'[a-z_]+'/g), [".on('value'"]);
});

test('requiring the module does not load Firebase', () => {
  require(SCRIPT);
  const loaded = Object.keys(require.cache).filter((k) => /[\\/](firebase\.js|firebase-admin[\\/])/.test(k));
  assert.deepEqual(loaded, []);
});

test('refuses to start without --i-approve-read-only (exit 2, nothing created)', () => {
  const recordings = path.join(__dirname, '..', 'recordings');
  const existedBefore = fs.existsSync(recordings);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS|GCLOUD_PROJECT|GOOGLE_CLOUD_PROJECT)/.test(key)) delete env[key];
  for (const args of [[], ['--device', 'TEST-001']]) {
    const run = spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /refusing to start: pass --i-approve-read-only/);
    assert.equal(run.stdout, '');
  }
  assert.equal(fs.existsSync(recordings), existedBefore);
});

test('argument parsing keeps output inside the gitignored recordings directory', () => {
  const { parseArgs, RECORDINGS_DIR, APPROVAL_FLAG } = require(SCRIPT);
  const ok = parseArgs([APPROVAL_FLAG]);
  assert.equal(ok.approved, true); assert.equal(ok.device, 'TEST-001');
  assert.equal(ok.out, path.join(RECORDINGS_DIR, 'TEST-001-sensors.csv'));
  assert.equal(parseArgs([]).approved, false);
  assert.throws(() => parseArgs(['--out', path.join(RECORDINGS_DIR, '..', 'escape.csv')]), /inside/);
  assert.throws(() => parseArgs(['--out', path.join(RECORDINGS_DIR, 'x.txt')]), /\.csv/);
  assert.throws(() => parseArgs(['--device', '../x']), /invalid --device/);
  assert.throws(() => parseArgs(['--write']), /unknown argument/);
  const gitignore = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
  assert.match(gitignore, /^recordings\/$/m);
});

test('rows store the raw snapshot unmodified with receipt time', () => {
  const { formatRow, CSV_HEADER } = require(SCRIPT);
  assert.equal(CSV_HEADER, 'received_at_ms,received_at_iso,device_id,snapshot_kind,raw_json');
  // Field names and values are kept exactly as uploaded, including a suspect pm10 that may be a count.
  const raw = { co2: 612.4, pm1: 7, pm25: 11, pm10: 1843, mq135_raw: 402, counter: 9, timestamp: 123456 };
  const line = formatRow(Date.UTC(2026, 11, 1, 6, 30), 'TEST-001', 'change', raw);
  assert.equal(line, `${Date.UTC(2026, 11, 1, 6, 30)},2026-12-01T06:30:00.000Z,TEST-001,change,"${JSON.stringify(raw).replace(/"/g, '""')}"\n`);
  const cells = line.trimEnd().match(/^(\d+),([^,]+),([^,]+),([^,]+),"(.*)"$/);
  assert.deepEqual(JSON.parse(cells[5].replace(/""/g, '"')), raw);
  assert.match(formatRow(0, 'TEST-001', 'initial', undefined), /,initial,null\n$/);
});
