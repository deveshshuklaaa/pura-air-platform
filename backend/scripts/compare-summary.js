'use strict';
// Summarises a prediction-service comparison log (recordings/<id>-shadow-compare.jsonl). Local, read-only.
//
//   node scripts/compare-summary.js recordings/TEST-001-shadow-compare.jsonl [--max-gap-s 60]
//
// Time-weighted figures use the interval from each line to the next. Intervals longer than --max-gap-s
// (service not running) are excluded and reported as gaps. The acceptance block mirrors the runbook's
// go-live criteria (including at most 6 fan switches in any 10 minutes, the live-run abort rule);
// "reasons sensible" stays a human check.
const fs = require('node:fs');

const DEFAULT_MAX_GAP_S = 60;
const ACCEPTANCE = Object.freeze({
  min_covered_h: 1, max_stale_periods_after_first_update: 0, max_fan_switches_per_h: 6, max_fan_switches_any_10min: 6,
});
const WINDOW_10MIN_MS = 10 * 60 * 1000;

// Most fan switches inside any 10-minute window (half-open: switch times t_j - t_i < 600 s). A switch is
// timed at the first line showing the new fan state.
function maxSwitchesInWindow(switchTimes, windowMs = WINDOW_10MIN_MS) {
  let best = 0;
  for (let i = 0, j = 0; j < switchTimes.length; j += 1) {
    while (switchTimes[j] - switchTimes[i] >= windowMs) i += 1;
    best = Math.max(best, j - i + 1);
  }
  return best;
}

function parseLines(text) {
  const rows = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (typeof r.t === 'number' && typeof r.shadow_fan === 'boolean') rows.push(r); else skipped += 1;
    } catch { skipped += 1; }
  }
  rows.sort((a, b) => a.t - b.t);
  return { rows, skipped };
}

// Short reason of a line (P2b `reason`; P2 logs only had the `reasons` array).
const reasonOf = (r) => (typeof r.reason === 'string' ? r.reason : (Array.isArray(r.reasons) && r.reasons.length ? r.reasons[0] : '(none)'));
const isStale = (r) => reasonOf(r).startsWith('device data stale');

function summarize(rows, { maxGapS = DEFAULT_MAX_GAP_S } = {}) {
  const maxGapMs = maxGapS * 1000;
  let coveredMs = 0;
  let fanOnMs = 0;
  let mistOnMs = 0;
  let fanSwitches = 0;
  const switchTimes = [];
  const gaps = [];
  for (let i = 0; i + 1 < rows.length; i += 1) {
    const dt = rows[i + 1].t - rows[i].t;
    if (rows[i + 1].shadow_fan !== rows[i].shadow_fan) { fanSwitches += 1; switchTimes.push(rows[i + 1].t); }
    if (dt > maxGapMs) { gaps.push({ start: rows[i].t, end: rows[i + 1].t, duration_s: dt / 1000 }); continue; }
    coveredMs += dt;
    if (rows[i].shadow_fan) fanOnMs += dt;
    if (rows[i].shadow_mist) mistOnMs += dt;
  }
  const coveredH = coveredMs / 3600000;

  const reasons = {};
  for (const r of rows) reasons[reasonOf(r)] = (reasons[reasonOf(r)] || 0) + 1;

  // Contiguous runs of "device data stale" lines.
  const stale = [];
  let open = null;
  rows.forEach((r, i) => {
    if (isStale(r)) {
      if (!open) open = { start: r.t, end: r.t, lines: 0, index: i };
      open.end = r.t; open.lines += 1;
    } else if (open) { stale.push(open); open = null; }
  });
  if (open) stale.push(open);
  const firstUpdate = rows.findIndex((r) => r.device_update_seen === true
    || (r.device_update_seen === undefined && !reasonOf(r).startsWith('waiting for device update') && !isStale(r)));
  const staleAfterFirstUpdate = firstUpdate < 0 ? [] : stale.filter((p) => p.index > firstUpdate);

  // Service output vs the device's reported fan, while the device is in SMART mode.
  const smart = rows.filter((r) => r.device_mode === 'SMART' && typeof r.device_fan === 'boolean');
  const agree = smart.filter((r) => r.device_fan === r.shadow_fan).length;

  const fanSwitchesPerH = coveredH > 0 ? fanSwitches / coveredH : null;
  const round = (x, d = 2) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);
  const summary = {
    lines: rows.length,
    first_t: rows.length ? rows[0].t : null,
    last_t: rows.length ? rows[rows.length - 1].t : null,
    covered_h: round(coveredH, 3),
    gaps: gaps.length,
    gap_list: gaps,
    fan_switches: fanSwitches,
    fan_switches_per_h: round(fanSwitchesPerH),
    max_fan_switches_any_10min: maxSwitchesInWindow(switchTimes),
    fan_on_pct: coveredMs ? round((100 * fanOnMs) / coveredMs, 1) : null,
    mist_on_pct: coveredMs ? round((100 * mistOnMs) / coveredMs, 1) : null,
    reasons: Object.fromEntries(Object.entries(reasons).sort((a, b) => b[1] - a[1])),
    first_update_t: firstUpdate < 0 ? null : rows[firstUpdate].t,
    stale_periods: stale.map(({ start, end, lines }) => ({ start, end, duration_s: (end - start) / 1000, lines })),
    stale_periods_after_first_update: staleAfterFirstUpdate.length,
    smart_agreement: {
      lines: smart.length, agree, disagree: smart.length - agree,
      pct: smart.length ? round((100 * agree) / smart.length, 1) : null,
    },
  };
  summary.acceptance = {
    criteria: ACCEPTANCE,
    covered_at_least_1h: coveredH >= ACCEPTANCE.min_covered_h,
    no_stale_after_first_update: firstUpdate >= 0 && staleAfterFirstUpdate.length <= ACCEPTANCE.max_stale_periods_after_first_update,
    fan_switches_ok: fanSwitchesPerH !== null && fanSwitchesPerH <= ACCEPTANCE.max_fan_switches_per_h,
    fan_switches_10min_ok: summary.max_fan_switches_any_10min <= ACCEPTANCE.max_fan_switches_any_10min,
    reasons_sensible: 'manual check: read the reasons histogram',
  };
  return summary;
}

function main(argv = process.argv.slice(2)) {
  let file = null;
  let maxGapS = DEFAULT_MAX_GAP_S;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--max-gap-s') maxGapS = Number(argv[++i]);
    else if (argv[i] === '--help' || argv[i] === '-h') { file = null; break; }
    else file = argv[i];
  }
  if (!file || !Number.isFinite(maxGapS) || maxGapS <= 0) {
    console.error('usage: node scripts/compare-summary.js <compare.jsonl> [--max-gap-s 60]');
    return 2;
  }
  const { rows, skipped } = parseLines(fs.readFileSync(file, 'utf8'));
  console.log(JSON.stringify({ skipped_lines: skipped, ...summarize(rows, { maxGapS }) }, null, 2));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { ACCEPTANCE, parseLines, summarize, reasonOf, maxSwitchesInWindow, main };
