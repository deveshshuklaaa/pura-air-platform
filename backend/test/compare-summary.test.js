'use strict';
// compare-summary.js on a hand-made fixture (test/fixtures/compare-sample.jsonl).
// Fixture: 12 lines, 2 invalid (corrupt JSON, no shadow_fan). Valid lines every 600 s from 0 to 4200 s,
// then a 7200 s gap (service down), then 11400 s and 12000 s.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseLines, summarize, maxSwitchesInWindow } = require('../scripts/compare-summary');

const FIXTURE = path.join(__dirname, 'fixtures', 'compare-sample.jsonl');
const T0 = 1767225600000;

test('summary of the fixture (hand-worked numbers)', () => {
  const { rows, skipped } = parseLines(fs.readFileSync(FIXTURE, 'utf8'));
  assert.equal(skipped, 2);
  assert.equal(rows.length, 10);
  const s = summarize(rows, { maxGapS: 900 });
  // Covered: 7 intervals of 600 s before the gap + 1 after = 4800 s = 1.333 h. Gap 4200 -> 11400 s excluded.
  assert.equal(s.covered_h, 1.333);
  assert.deepEqual(s.gap_list, [{ start: T0 + 4200000, end: T0 + 11400000, duration_s: 7200 }]);
  // Fan sequence F F T T T T F F | T F: 4 switches (counted across the gap) -> 4 / 1.333 h = 3.0 per hour.
  assert.equal(s.fan_switches, 4);
  assert.equal(s.fan_switches_per_h, 3);
  // Fan ON intervals start at 1200, 1800, 2400, 3000 and 11400 s: 3000 of 4800 s = 62.5 %.
  assert.equal(s.fan_on_pct, 62.5);
  // Mist ON only on the 3600 s line: 600 of 4800 s = 12.5 %.
  assert.equal(s.mist_on_pct, 12.5);
  assert.deepEqual(s.reasons, {
    'PM clear': 3, 'device data stale': 3, 'waiting for device update': 1,
    'fan on: pm25 EXCEEDED': 1, 'fan on: PM not clear': 1, 'fan off: PM clear': 1,
  });
  // Stale runs: 2400-3000 s (2 lines) and 11400 s (1 line); the first update is the 600 s line.
  assert.deepEqual(s.stale_periods, [
    { start: T0 + 2400000, end: T0 + 3000000, duration_s: 600, lines: 2 },
    { start: T0 + 11400000, end: T0 + 11400000, duration_s: 0, lines: 1 },
  ]);
  assert.equal(s.first_update_t, T0 + 600000);
  assert.equal(s.stale_periods_after_first_update, 2);
  // SMART lines with a boolean device_fan: 9 (the 3000 s line is ECO). Disagree at 1200, 3600, 11400 s.
  assert.deepEqual(s.smart_agreement, { lines: 9, agree: 6, disagree: 3, pct: 66.7 });
  assert.equal(s.acceptance.covered_at_least_1h, true);
  assert.equal(s.acceptance.no_stale_after_first_update, false);
  assert.equal(s.acceptance.fan_switches_ok, true);
  // Switches at 1200, 3600, 11400 and 12000 s: no two are less than 600 s apart -> 1 in any 10 min.
  assert.equal(s.max_fan_switches_any_10min, 1);
  assert.equal(s.acceptance.fan_switches_10min_ok, true);
});

test('max fan switches in any 10 minutes: oscillation fixture fails the acceptance (> 6)', () => {
  // test/fixtures/compare-oscillation.jsonl: 150 lines every 5 s. The fan flips on lines 1-8 (switches at
  // 5, 10, ..., 40 s, like the 2 Dec warm-up echo), then stays OFF, then turns ON at 700 s.
  const { rows, skipped } = parseLines(fs.readFileSync(path.join(__dirname, 'fixtures', 'compare-oscillation.jsonl'), 'utf8'));
  assert.deepEqual([rows.length, skipped], [150, 0]);
  const s = summarize(rows);
  assert.equal(s.fan_switches, 9);
  assert.equal(s.max_fan_switches_any_10min, 8); // 700 - 5 = 695 s >= 600 s: the last switch is outside
  assert.equal(s.acceptance.criteria.max_fan_switches_any_10min, 6);
  assert.equal(s.acceptance.fan_switches_10min_ok, false);
  // Exactly 6 in a window passes; the window is half-open (600 s apart = different windows).
  assert.equal(maxSwitchesInWindow([0, 1, 2, 3, 4, 5].map((k) => k * 60000)), 6);
  assert.equal(maxSwitchesInWindow([0, 599999]), 2);
  assert.equal(maxSwitchesInWindow([0, 600000]), 1);
  assert.equal(maxSwitchesInWindow([]), 0);
  const six = rows.slice(0, 7).concat(rows.slice(8).map((r) => ({ ...r, shadow_fan: r.t - rows[0].t >= 700000 }))); // lines 0-6 + steady
  assert.equal(summarize(six).max_fan_switches_any_10min, 6);
  assert.equal(summarize(six).acceptance.fan_switches_10min_ok, true);
});

test('P2 logs without `reason` fall back to reasons[0]; empty input is safe', () => {
  const rows = [
    { t: T0, shadow_fan: false, reasons: ['service warming up (PM history insufficient): ...'] },
    { t: T0 + 5000, shadow_fan: false, reasons: [] },
  ];
  const s = summarize(rows);
  assert.deepEqual(Object.keys(s.reasons), ['service warming up (PM history insufficient): ...', '(none)']);
  const empty = summarize([]);
  assert.deepEqual([empty.lines, empty.covered_h, empty.fan_switches_per_h, empty.acceptance.fan_switches_ok], [0, 0, null, false]);
});

test('CLI prints JSON for a file and exits 2 without one', () => {
  const script = path.join(__dirname, '..', 'scripts', 'compare-summary.js');
  const ok = spawnSync(process.execPath, [script, FIXTURE, '--max-gap-s', '900'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).fan_switches, 4);
  const bad = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
});
