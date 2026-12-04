'use strict';
// Offline, read-only check of the forecast model on our own device's recordings (P3, A7).
//
//   node scripts/model-eval.js [recordings/TEST-001-2026-12-02.jsonl ...] [--every-s 60]
//
// Replays recorded RTDB events through ingest-clean.js, then at every origin t0 (each --every-s seconds)
// asks the AI sidecar for a forecast from the last 180 min of cleaned samples up to t0 (exactly what the
// service sends), and compares the p50 PM2.5 at 10 and 30 min with
//   truth       the mean of clean PM2.5 samples within +-150 s of t0 + h (the model card's 5-minute target),
//               needing samples in at least 4 of those 5 minutes;
//   persistence the mean of clean PM2.5 samples in the minute before t0 ("same as now").
// Both are scored on the same origins (paired). Also reported: how often the truth fell inside p10-p90.
// Nothing is written anywhere; the sidecar is started as a child process and stopped at the end.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { cleanSamples } = require('../ingest-clean');
const { modelRequest } = require('../prediction-service');
const ai = require('../ai-client');

const HORIZONS = [10, 30];
const MIN = 60000;

const clean = (s) => s.pm25 !== null && !s.pm_contaminated && !s.reboot_warmup;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function truthAt(samples, t) {
  const win = samples.filter((s) => clean(s) && s.t_ms >= t - 150000 && s.t_ms <= t + 150000);
  const minutes = new Set(win.map((s) => Math.floor((s.t_ms - (t - 150000)) / MIN)));
  return minutes.size >= 4 ? mean(win.map((s) => s.pm25)) : null;
}

function persistenceAt(samples, t) {
  return mean(samples.filter((s) => clean(s) && s.t_ms > t - MIN && s.t_ms <= t).map((s) => s.pm25));
}

// Pure scoring. forecasts: [{ t0, fc: sidecar forecast object or null }].
function score(samples, forecasts) {
  const out = {};
  for (const h of HORIZONS) {
    const rows = [];
    for (const { t0, fc } of forecasts) {
      const q = fc && fc[`h${h}`];
      const truth = truthAt(samples, t0 + h * MIN);
      const pers = persistenceAt(samples, t0);
      if (!q || truth === null || pers === null) continue;
      rows.push({ model: Math.abs(q.p50 - truth), pers: Math.abs(pers - truth), inside: truth >= q.p10 && truth <= q.p90 });
    }
    const r = (x) => (x === null ? null : Math.round(x * 100) / 100);
    const maeModel = mean(rows.map((x) => x.model));
    const maePers = mean(rows.map((x) => x.pers));
    out[`${h}min`] = {
      n: rows.length,
      mae_model: r(maeModel),
      mae_persistence: r(maePers),
      skill_vs_persistence_pct: rows.length && maePers > 0 ? Math.round(1000 * (1 - maeModel / maePers)) / 10 : null,
      p10_p90_coverage_pct: rows.length ? Math.round(1000 * rows.filter((x) => x.inside).length / rows.length) / 10 : null,
    };
  }
  return out;
}

function origins(samples, everyMs) {
  const list = [];
  if (!samples.length) return list;
  for (let t = samples[0].t_ms + everyMs; t <= samples[samples.length - 1].t_ms; t += everyMs) list.push(t);
  return list;
}

// Minimal sequential JSON-lines driver for the sidecar (the service's ai-client rate-limits to 1/min).
function startSidecar() {
  const child = spawn(ai.defaultPython(), [path.join(ai.SIDECAR_DIR, 'sidecar.py')], {
    cwd: ai.SIDECAR_DIR, env: ai.childEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  });
  child.stdout.setEncoding('utf8');
  let buf = '';
  const waiters = [];
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const w = waiters.shift();
      if (w) w(JSON.parse(line));
    }
  });
  const next = () => new Promise((resolve) => waiters.push(resolve));
  return {
    ready: next(),
    ask(body) { const p = next(); child.stdin.write(`${JSON.stringify(body)}\n`); return p; },
    stop() { child.stdin.end(); },
  };
}

async function main(argv = process.argv.slice(2)) {
  let everyS = 60;
  const files = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--every-s') everyS = Number(argv[++i]);
    else files.push(argv[i]);
  }
  if (!files.length) {
    const dir = path.join(__dirname, '..', 'recordings');
    for (const f of fs.readdirSync(dir)) if (/^TEST-001-\d{4}-\d\d-\d\d\.jsonl$/.test(f)) files.push(path.join(dir, f));
  }
  const events = [];
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line)); } catch { /* skip */ }
    }
  }
  const { samples, stats } = cleanSamples(events);
  const sc = startSidecar();
  const ready = await sc.ready;
  if (!ready.ok) throw new Error('sidecar failed to start');
  const forecasts = [];
  for (const t0 of origins(samples, everyS * 1000)) {
    const body = modelRequest(samples.filter((s) => s.t_ms <= t0), t0);
    const r = await sc.ask({ id: t0, ...body, history: body.history });
    forecasts.push({ t0, fc: r.ok ? r.forecast : null });
  }
  sc.stop();
  const cleanPm = samples.filter(clean).map((s) => s.pm25);
  console.log(JSON.stringify({
    files: files.map((f) => path.basename(f)),
    samples: stats.samples, clean_pm_samples: cleanPm.length, data_minutes: Math.round((cleanPm.length * 5) / 60),
    pm25_range: cleanPm.length ? [Math.min(...cleanPm), Math.max(...cleanPm)] : null, pm25_mean: Math.round(10 * mean(cleanPm)) / 10,
    origins: forecasts.length, origins_with_forecast: forecasts.filter((f) => f.fc).length, every_s: everyS,
    model_versions: ready.model_versions, results: score(samples, forecasts),
  }, null, 2));
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exitCode = 1; });

module.exports = { score, truthAt, persistenceAt, origins, HORIZONS };
