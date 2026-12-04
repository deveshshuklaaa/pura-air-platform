'use strict';
// Client for the AI sidecar (ai-sidecar/sidecar.py): forecast and cause models from the vendored runtime.
//
// - Spawns the sidecar once and keeps it running. It answers one JSON line per request (protocol in
//   sidecar.py). Loading the models takes ~10-15 s; requests are sent only after its "ready" line.
// - Never blocks the caller: request() only starts work and returns at once; the answer is stored when
//   it arrives. The 5 s evaluation loop reads the stored answer with fresh().
// - At most one request per min_interval_ms (60 s), one at a time. A fresh answer is reused until it is
//   older than max_age_ms (120 s); after that fresh() returns null and the service falls back to its
//   TPF-only behaviour ("model unavailable").
// - Per-request timeout 3 s: the process is killed and restarted with backoff. A crash, a failed spawn
//   or no "ready" line within start_timeout_ms also restarts it with backoff. A good answer resets it.
// - The child gets the parent's environment without Firebase or Google credential variables.
// - Log lines carry state words and counts only (no payloads, no paths, no credentials).
const path = require('node:path');
const childProcess = require('node:child_process');

const SIDECAR_DIR = path.resolve(__dirname, '..', 'ai-sidecar');
const DEFAULTS = Object.freeze({
  request_timeout_ms: 3000,
  min_interval_ms: 60000,
  max_age_ms: 120000,
  start_timeout_ms: 60000,
  backoff_ms: Object.freeze([1000, 2000, 5000, 10000, 30000, 60000]),
});
const SECRET_ENV = /^(FIREBASE_|GOOGLE_APPLICATION_CREDENTIALS$|GOOGLE_CLOUD_|GCLOUD_)/;

function defaultPython() {
  if (process.env.PURA_AI_PYTHON) return process.env.PURA_AI_PYTHON;
  return process.platform === 'win32'
    ? path.join(SIDECAR_DIR, '.venv', 'Scripts', 'python.exe')
    : path.join(SIDECAR_DIR, '.venv', 'bin', 'python');
}

function childEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_ENV.test(k)));
}

function createAiClient(options = {}) {
  const {
    spawn = childProcess.spawn,
    python = defaultPython(),
    script = path.join(SIDECAR_DIR, 'sidecar.py'),
    now = Date.now,
    log = () => {},
    timers = { setTimeout, clearTimeout },
  } = options;
  const cfg = { ...DEFAULTS, ...(options.config || {}) };

  let child = null;
  let state = 'off'; // off | starting | ready | down
  let stopping = false;
  let buffer = '';
  let inFlight = null; // { id, sent_at, timer }
  let nextId = 1;
  let lastRequestAt = null;
  let result = null; // { at, forecast, cause, model_versions }
  let failures = 0;
  let restartTimer = null;
  let startTimer = null;
  const stats = { spawns: 0, requests: 0, responses: 0, timeouts: 0, errors: 0, restarts: 0 };

  function clear(t) { if (t) timers.clearTimeout(t); }

  function scheduleRestart(why) {
    if (stopping || restartTimer) return;
    const delay = cfg.backoff_ms[Math.min(failures, cfg.backoff_ms.length - 1)];
    failures += 1;
    state = 'down';
    log(`ai_sidecar_down reason=${why} restart_in_ms=${delay}`);
    restartTimer = timers.setTimeout(() => { restartTimer = null; stats.restarts += 1; spawnChild(); }, delay);
  }

  function kill(why) {
    const c = child;
    child = null;
    if (inFlight) { clear(inFlight.timer); inFlight = null; }
    clear(startTimer); startTimer = null;
    if (c) {
      c.removeAllListeners && c.removeAllListeners('exit');
      try { c.kill(); } catch { /* already gone */ }
    }
    scheduleRestart(why);
  }

  function onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { stats.errors += 1; return; }
    if (!msg || typeof msg !== 'object') return;
    if (state === 'starting') {
      clear(startTimer); startTimer = null;
      if (msg.ok === true && msg.ready === true) {
        state = 'ready';
        log(`ai_sidecar_ready forecast=${msg.model_versions && msg.model_versions.forecast} cause=${msg.model_versions && msg.model_versions.cause}`);
      } else {
        stats.errors += 1;
        kill('load_failed');
      }
      return;
    }
    if (!inFlight || msg.id !== inFlight.id) return; // late or unknown answer
    clear(inFlight.timer);
    inFlight = null;
    if (msg.ok === true) {
      stats.responses += 1;
      failures = 0;
      result = { at: now(), forecast: msg.forecast || null, cause: msg.cause || null, model_versions: msg.model_versions || null };
    } else {
      stats.errors += 1;
      log('ai_request_error');
    }
  }

  function spawnChild() {
    if (stopping) return;
    state = 'starting';
    buffer = '';
    stats.spawns += 1;
    let c;
    try {
      c = spawn(python, [script], { cwd: path.dirname(script), env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      child = null;
      scheduleRestart('spawn_failed');
      return;
    }
    child = c;
    c.stdout.setEncoding && c.stdout.setEncoding('utf8');
    c.stdout.on('data', (chunk) => {
      if (child !== c) return;
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (line) onLine(line);
        if (child !== c) return;
      }
    });
    if (c.stderr) c.stderr.on('data', () => {}); // drained; the sidecar's diagnostics are not logged
    if (c.stdin && c.stdin.on) c.stdin.on('error', () => {});
    c.on('error', () => { if (child === c) kill('spawn_failed'); });
    c.on('exit', () => { if (child === c) { child = null; kill('exited'); } });
    startTimer = timers.setTimeout(() => { startTimer = null; if (child === c && state === 'starting') kill('start_timeout'); }, cfg.start_timeout_ms);
  }

  return {
    start() { stopping = false; if (!child && !restartTimer) spawnChild(); },

    // Sends one request if the sidecar is ready, nothing is in flight and the last request is at least
    // min_interval_ms old. build() is called only then and returns { history, now_ms, alert_aqi }.
    // Returns true when a request was sent.
    request(build) {
      const t = now();
      if (state !== 'ready' || !child || inFlight) return false;
      if (lastRequestAt !== null && t - lastRequestAt < cfg.min_interval_ms) return false;
      let body;
      try { body = build(); } catch { stats.errors += 1; return false; }
      if (!body) return false;
      const id = nextId;
      nextId += 1;
      lastRequestAt = t;
      stats.requests += 1;
      const timer = timers.setTimeout(() => {
        if (inFlight && inFlight.id === id) { stats.timeouts += 1; kill('timeout'); }
      }, cfg.request_timeout_ms);
      inFlight = { id, sent_at: t, timer };
      try {
        child.stdin.write(`${JSON.stringify({ id, ...body })}\n`);
      } catch {
        kill('write_failed');
        return false;
      }
      return true;
    },

    // The last good answer if it is at most max_age_ms old, else null.
    fresh(t = now()) {
      return result && t - result.at <= cfg.max_age_ms ? result : null;
    },

    status(t = now()) {
      if (this.fresh(t)) return 'fresh';
      return state === 'ready' ? (result ? 'stale' : 'waiting') : state;
    },

    get stats() { return { ...stats }; },
    get state() { return state; },

    stop() {
      stopping = true;
      clear(restartTimer); restartTimer = null;
      clear(startTimer); startTimer = null;
      if (inFlight) { clear(inFlight.timer); inFlight = null; }
      const c = child;
      child = null;
      state = 'off';
      if (c) { try { c.stdin.end(); } catch { /* ignore */ } try { c.kill(); } catch { /* ignore */ } }
    },
  };
}

// Compact payload fields from a sidecar answer (A5): integers or null.
function compactForecast(answer) {
  const f = answer && answer.forecast;
  if (!f) return null;
  const int = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x) : null);
  const get = (h, q) => (f[h] ? int(f[h][q]) : null);
  return {
    p10_10: get('h10', 'p10'), p50_10: get('h10', 'p50'), p50_30: get('h30', 'p50'),
    p90_30: get('h30', 'p90'), p50_60: get('h60', 'p50'), tta_min: int(f.minutes_to_alert),
  };
}

// "cooking" (or another named cause) only when the model is sure; null when uncertain or PM not rising
// (the runtime reports "normal" when PM is not rising).
function compactCause(answer) {
  const c = answer && answer.cause;
  if (!c || c.uncertain !== false || typeof c.label !== 'string' || c.label === 'normal') return null;
  return c.label;
}

// Decision input (decision.js `model`): p50 PM2.5 at 10 / 30 min and the runtime's trend word.
function decisionInput(answer) {
  const fc = compactForecast(answer);
  if (!fc) return null;
  return { p50_10: fc.p50_10, p50_30: fc.p50_30, trend: answer.forecast.trend || null };
}

module.exports = { DEFAULTS, SIDECAR_DIR, createAiClient, compactForecast, compactCause, decisionInput, childEnv, defaultPython };
