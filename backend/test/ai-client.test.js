'use strict';
// AI sidecar client (ai-client.js) with a fake child process and fake timers: no Python, no network.
// The last test runs the real sidecar when ai-sidecar/.venv exists (skipped otherwise).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const ai = require('../ai-client');

// Fake timers: run() fires everything due at the fake clock.
function fakeTimers(clock) {
  let seq = 0;
  const pending = new Map();
  return {
    setTimeout(fn, ms) { seq += 1; pending.set(seq, { at: clock.t + ms, fn }); return seq; },
    clearTimeout(id) { pending.delete(id); },
    run() {
      for (;;) {
        const due = [...pending.entries()].filter(([, p]) => p.at <= clock.t).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) return;
        pending.delete(due[0]);
        due[1].fn();
      }
    },
    get size() { return pending.size; },
  };
}

// Fake sidecar process: lines written to stdin are recorded; the test answers with reply().
function fakeSpawner() {
  const procs = [];
  const spawn = (cmd, args, opts) => {
    const p = new EventEmitter();
    p.cmd = cmd; p.args = args; p.opts = opts; p.killed = false; p.lines = [];
    p.stdout = new EventEmitter(); p.stdout.setEncoding = () => {};
    p.stderr = new EventEmitter();
    p.stdin = new EventEmitter();
    p.stdin.write = (s) => { p.lines.push(JSON.parse(s)); return true; };
    p.stdin.end = () => {};
    p.kill = () => { p.killed = true; };
    p.say = (obj) => p.stdout.emit('data', `${JSON.stringify(obj)}\n`);
    p.ready = () => p.say({ ok: true, ready: true, model_versions: { forecast: 'fc-1.0.0', cause: 'cz-1.0.0' } });
    procs.push(p);
    return p;
  };
  return { spawn, procs };
}

const ANSWER = {
  forecast: { h10: { p10: 40.2, p50: 70.6, p90: 96.5 }, h30: { p10: 23.3, p50: 72.4, p90: 91.7 }, h60: { p10: 15.7, p50: 31.4, p90: 74.9 }, minutes_to_alert: 12, trend: 'rising' },
  cause: { label: 'cooking', uncertain: false },
  model_versions: { forecast: 'fc-1.0.0', cause: 'cz-1.0.0' },
};

function setup(config = {}) {
  const clock = { t: 1000000 };
  const timers = fakeTimers(clock);
  const sp = fakeSpawner();
  const logs = [];
  const client = ai.createAiClient({ spawn: sp.spawn, python: 'py', script: '/x/sidecar.py', now: () => clock.t, timers, log: (l) => logs.push(l), config });
  const body = () => ({ history: [{ ts_ms: clock.t, pm25: 10 }], now_ms: clock.t, alert_aqi: 100 });
  return { clock, timers, sp, logs, client, body };
}

test('spawns once; no request before the ready line; then one request per 60 s, one at a time', () => {
  const { clock, sp, client, body } = setup();
  client.start();
  client.start();
  assert.equal(sp.procs.length, 1);
  assert.equal(client.request(body), false); // still loading
  sp.procs[0].ready();
  assert.equal(client.state, 'ready');
  assert.equal(client.request(body), true);
  assert.equal(client.request(body), false); // in flight
  const req = sp.procs[0].lines[0];
  assert.deepEqual(Object.keys(req), ['id', 'history', 'now_ms', 'alert_aqi']);
  sp.procs[0].say({ ok: true, id: req.id, ...ANSWER });
  assert.deepEqual(client.fresh().forecast, ANSWER.forecast);
  clock.t += 59999;
  assert.equal(client.request(body), false); // reuse the fresh answer
  clock.t += 1;
  assert.equal(client.request(body), true);
  assert.equal(sp.procs[0].lines.length, 2);
});

test('request() never waits: build() is called only when a request is due, and errors in build() are contained', () => {
  const { sp, client } = setup();
  client.start();
  sp.procs[0].ready();
  let calls = 0;
  assert.equal(client.request(() => { calls += 1; throw new Error('boom'); }), false);
  assert.equal(calls, 1);
  assert.equal(client.stats.errors, 1);
});

test('fresh() for 120 s after the answer, then null (unavailable)', () => {
  const { clock, sp, client, body } = setup();
  client.start();
  sp.procs[0].ready();
  client.request(body);
  sp.procs[0].say({ ok: true, id: 1, ...ANSWER });
  assert.equal(client.status(), 'fresh');
  clock.t += 120000;
  assert.ok(client.fresh());
  clock.t += 1;
  assert.equal(client.fresh(), null);
  assert.equal(client.status(), 'stale');
});

test('timeout 3 s: process killed, restarted with backoff, answer to the dead request ignored', () => {
  const { clock, timers, sp, client, body, logs } = setup();
  client.start();
  sp.procs[0].ready();
  client.request(body);
  clock.t += 2999; timers.run();
  assert.equal(sp.procs[0].killed, false);
  clock.t += 1; timers.run();
  assert.equal(sp.procs[0].killed, true);
  assert.equal(client.stats.timeouts, 1);
  assert.equal(client.state, 'down');
  assert.match(logs.at(-1), /^ai_sidecar_down reason=timeout restart_in_ms=1000$/);
  sp.procs[0].say({ ok: true, id: 1, ...ANSWER }); // too late
  assert.equal(client.fresh(), null);
  clock.t += 1000; timers.run();
  assert.equal(sp.procs.length, 2);
  assert.equal(client.stats.restarts, 1);
});

test('crash: restart with growing backoff (1, 2, 5 s ...), reset after a good answer', () => {
  const { clock, timers, sp, client, body, logs } = setup();
  client.start();
  const delays = [];
  for (let k = 0; k < 4; k += 1) {
    sp.procs.at(-1).emit('exit', 1);
    delays.push(Number(/restart_in_ms=(\d+)/.exec(logs.at(-1))[1]));
    clock.t += delays.at(-1); timers.run();
  }
  assert.deepEqual(delays, [1000, 2000, 5000, 10000]);
  assert.equal(sp.procs.length, 5);
  sp.procs.at(-1).ready();
  client.request(body);
  sp.procs.at(-1).say({ ok: true, id: 1, ...ANSWER });
  sp.procs.at(-1).emit('exit', 1);
  assert.match(logs.at(-1), /restart_in_ms=1000$/);
});

test('load failure line, spawn error and start timeout all restart; ok:false answers keep the process', () => {
  const { clock, timers, sp, client, body } = setup({ start_timeout_ms: 30000 });
  client.start();
  sp.procs[0].say({ ok: false, error: 'model load failed' });
  assert.equal(sp.procs[0].killed, true);
  clock.t += 1000; timers.run();
  sp.procs[1].emit('error', new Error('ENOENT'));
  assert.equal(client.state, 'down');
  clock.t += 2000; timers.run();
  assert.equal(sp.procs.length, 3);
  clock.t += 30000; timers.run(); // no ready line in time
  assert.equal(sp.procs[2].killed, true);
  clock.t += 5000; timers.run();
  sp.procs[3].ready();
  client.request(body);
  sp.procs[3].say({ ok: false, id: 1, error: 'ValueError: x' });
  assert.equal(sp.procs[3].killed, false);
  assert.equal(client.fresh(), null);
  assert.equal(client.state, 'ready');
});

test('spawn that throws is retried; stop() kills and never restarts', () => {
  const clock = { t: 0 };
  const timers = fakeTimers(clock);
  let n = 0;
  const client = ai.createAiClient({ spawn: () => { n += 1; throw new Error('no python'); }, now: () => clock.t, timers });
  client.start();
  assert.equal(client.state, 'down');
  clock.t += 1000; timers.run();
  assert.equal(n, 2);
  client.stop();
  clock.t += 120000; timers.run();
  assert.equal(n, 2);
  assert.equal(client.state, 'off');
  assert.equal(timers.size, 0);
});

test('child environment carries no Firebase or Google credential variables', () => {
  const env = ai.childEnv({ PATH: 'p', FIREBASE_SERVICE_ACCOUNT_JSON: 's', FIREBASE_DATABASE_URL: 'u', GOOGLE_APPLICATION_CREDENTIALS: 'g', HOME: 'h' });
  assert.deepEqual(env, { PATH: 'p', HOME: 'h' });
  const { sp, client } = setup();
  client.start();
  assert.equal(Object.keys(sp.procs[0].opts.env).some((k) => /^FIREBASE_/.test(k)), false);
  assert.deepEqual(sp.procs[0].args, ['/x/sidecar.py']);
});

test('compact payload fields and decision input', () => {
  assert.deepEqual(ai.compactForecast({ forecast: ANSWER.forecast }), { p10_10: 40, p50_10: 71, p50_30: 72, p90_30: 92, p50_60: 31, tta_min: 12 });
  assert.equal(ai.compactForecast(null), null);
  assert.equal(ai.compactForecast({ forecast: null }), null);
  assert.deepEqual(ai.compactForecast({ forecast: { h10: null, h30: { p50: 5 }, minutes_to_alert: null } }),
    { p10_10: null, p50_10: null, p50_30: 5, p90_30: null, p50_60: null, tta_min: null });
  assert.equal(ai.compactCause({ cause: { label: 'cooking', uncertain: false } }), 'cooking');
  assert.equal(ai.compactCause({ cause: { label: 'cooking', uncertain: true } }), null);
  assert.equal(ai.compactCause({ cause: { label: 'normal', uncertain: false } }), null);
  assert.equal(ai.compactCause(null), null);
  assert.deepEqual(ai.decisionInput(ANSWER), { p50_10: 71, p50_30: 72, trend: 'rising' });
  assert.equal(ai.decisionInput({ forecast: null }), null);
});

const PY = ai.defaultPython();
test('real sidecar end to end (skipped without ai-sidecar/.venv)', { skip: !fs.existsSync(PY) && 'no ai-sidecar/.venv', timeout: 120000 }, async () => {
  const logs = [];
  const client = ai.createAiClient({ log: (l) => logs.push(l) });
  client.start();
  const until = async (cond, ms) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); };
  try {
    await until(() => client.state === 'ready', 90000);
    assert.equal(client.state, 'ready', logs.join('\n'));
    const now = Date.now();
    const history = [];
    for (let s = -7200; s <= 0; s += 5) history.push({ ts_ms: now + s * 1000, pm25: 12, pm10: 17, pm1: 8, co2: 600, temperature: 27, humidity: 55 });
    assert.equal(client.request(() => ({ history, now_ms: now, alert_aqi: 100 })), true);
    await until(() => client.fresh(), 10000);
    const fc = ai.compactForecast(client.fresh());
    assert.ok(fc && Number.isInteger(fc.p50_30) && fc.p50_30 < 30, JSON.stringify(fc));
    assert.equal(ai.compactCause(client.fresh()), null);
    assert.ok(logs.some((l) => /^ai_sidecar_ready forecast=fc-1\.0\.0 cause=cz-1\.0\.0$/.test(l)));
  } finally {
    client.stop();
  }
});
