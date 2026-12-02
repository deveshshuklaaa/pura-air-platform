'use strict';
// Phase P2 prediction service, SHADOW MODE.
//
// Reads devices/<id>/sensors and devices/<id>/state (read-only listeners), records every received event
// to backend/recordings (gitignored), evaluates ingest-clean -> tpf -> decision every 5 s, and publishes
// the result ONLY to devices/<id>/forecast_shadow. The device never reads forecast_shadow, so nothing
// here can switch a relay (contract §5: only `forecast` drives SMART mode).
//
// Safety:
// - ALLOWED_WRITE_PATHS is the single list of writable paths; writeGuarded() throws for anything else.
//   There is no code path that writes the live forecast node; live mode is P3 and a separate change.
// - Refuses to start without --device <id> and --i-approve-shadow-write (exit 2, Firebase never loaded).
// - Never logs credentials, the database URL or payloads. Status lines carry state words only.
const fs = require('node:fs');
const path = require('node:path');
const { cleanSamples, toTpfSamples } = require('./ingest-clean');
const tpf = require('./tpf');
const decision = require('./decision');
const { calculateAqi } = require('./aqi');
const { buildForecast } = require('./forecast.js');

const ALLOWED_WRITE_PATHS = Object.freeze(['devices/<id>/forecast_shadow']);
const APPROVAL_FLAG = '--i-approve-shadow-write';
const RECORDINGS_DIR = path.resolve(__dirname, 'recordings');
const PROFILES_FILE = path.resolve(__dirname, 'config', 'tpf-profiles.json');
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const EVALUATE_EVERY_MS = 5000;
const REFRESH_MS = 30000;
const STATUS_EVERY_MS = 30000;
const HISTORY_MS = 30 * 60 * 1000;
const FORECAST_POINTS = 60; // as durable-telemetry.js feeds buildForecast
const TPF_PARAMETERS = ['pm25', 'pm10', 'co2'];

function shadowPath(deviceId) {
  if (!DEVICE_ID.test(deviceId || '')) throw new Error('invalid device id');
  return ALLOWED_WRITE_PATHS[0].replace('<id>', deviceId);
}

// The only write entry point. Throws (before any I/O) for any path not in ALLOWED_WRITE_PATHS.
function writeGuarded(rtdb, deviceId, targetPath, value) {
  if (!DEVICE_ID.test(deviceId || '')) throw new Error('write refused: invalid device id');
  const allowed = ALLOWED_WRITE_PATHS.map((p) => p.replace('<id>', deviceId));
  if (!allowed.includes(targetPath)) throw new Error(`write refused: ${targetPath} is not in ALLOWED_WRITE_PATHS`);
  return rtdb.set(targetPath, value);
}

// Read-only listeners plus the single guarded set(), over the Admin SDK database.
function firebaseAdapter(database) {
  return {
    onValue(refPath, onData, onError) {
      const ref = database.ref(refPath);
      const handler = (snapshot) => onData(snapshot.val());
      ref.on('value', handler, onError);
      return () => ref.off('value', handler);
    },
    set(refPath, value) { return database.ref(refPath).set(value); },
  };
}

const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const recordingFile = (dir, deviceId, ms) => path.join(dir, `${deviceId}-${utcDate(ms)}.jsonl`);

// Last `windowMs` of recorded events (today's and yesterday's UTC files), sorted by receipt time.
function loadRecentEvents(dir, deviceId, now, windowMs = HISTORY_MS) {
  const files = [...new Set([recordingFile(dir, deviceId, now - windowMs), recordingFile(dir, deviceId, now)])];
  const events = [];
  let skipped = 0;
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (typeof e.received_at_ms === 'number' && e.received_at_ms >= now - windowMs && e.received_at_ms <= now) events.push(e);
      } catch { skipped += 1; }
    }
  }
  events.sort((a, b) => a.received_at_ms - b.received_at_ms);
  return { events, skipped };
}

function loadPolicyState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && typeof parsed.fan === 'boolean' && typeof parsed.mist === 'boolean') {
      return { ...decision.initialPolicyState(), ...parsed };
    }
  } catch { /* missing or unreadable: start fresh */ }
  return decision.initialPolicyState();
}

function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// aqi_10min / aqi_30min from the existing buildForecast, on the backend AQI of clean, uncontaminated PM.
function aqiForecast(samples, now) {
  const points = samples
    .filter((s) => !s.pm_contaminated && !s.reboot_warmup && s.pm25 !== null && s.pm10 !== null)
    .map((s) => ({ timestamp: s.t_ms, aqi: (calculateAqi({ pm25: s.pm25, pm10: s.pm10 }) || {}).aqi }))
    .filter((p) => typeof p.aqi === 'number')
    .slice(-FORECAST_POINTS);
  const f = points.length ? buildForecast(points, now, now) : null;
  return { aqi_10min: f ? f.aqi_10min : null, aqi_30min: f ? f.aqi_30min : null };
}

function createService(options) {
  const {
    deviceId, rtdb, now = Date.now, recordingsDir = RECORDINGS_DIR, profilesDoc,
    profileName = null, log = (line) => console.log(line),
  } = options;
  const target = shadowPath(deviceId);
  const profile = profileName || profilesDoc.default_profile;
  const thresholds = Object.fromEntries(TPF_PARAMETERS.map((p) => [p, tpf.resolveThresholds(profilesDoc, profile, p)]));
  const decisionCfg = decision.resolveDecisionConfig(profilesDoc, profile);
  const policyFile = path.join(recordingsDir, `${deviceId}-policy-state.json`);
  const compareFile = path.join(recordingsDir, `${deviceId}-shadow-compare.jsonl`);

  let history = [];
  let latest = { sensors: null, state: null };
  let policyState = decision.initialPolicyState();
  let lastWritten = null; // { at, signature }
  let writeInFlight = null;
  let lastWriteResult = 'none';
  let lastDecision = null;
  let unsubscribers = [];
  const timers = [];

  function record(kind, value) {
    const t = now();
    if (kind === 'sensors') latest.sensors = value; else latest.state = value;
    const event = { received_at_ms: t, kind, sensors: latest.sensors, state: latest.state };
    fs.mkdirSync(recordingsDir, { recursive: true });
    fs.appendFileSync(recordingFile(recordingsDir, deviceId, t), `${JSON.stringify(event)}\n`);
    history.push(event);
    history = history.filter((e) => e.received_at_ms >= t - HISTORY_MS);
  }

  function evaluate() {
    const t = now();
    const { samples } = cleanSamples(history, { settle_s: decisionCfg.settle_s });
    const latestClean = samples.length ? samples[samples.length - 1] : null;
    const outputs = {};
    for (const p of TPF_PARAMETERS) {
      outputs[p] = tpf.evaluateParameter({ parameter: p, samples: toTpfSamples(samples, p), now: t, thresholds: thresholds[p], source: 'server' });
    }
    const d = decision.decide(outputs, latestClean, policyState, t, decisionCfg);
    policyState = d.nextPolicyState;
    const payload = {
      fan: d.fan === true,
      mist: d.mist === true,
      ...aqiForecast(samples, t),
      calculated_at: t,
      tpf: Object.fromEntries(TPF_PARAMETERS.map((p) => [p, { status: outputs[p].status, eta_s: outputs[p].eta_s, confidence: outputs[p].confidence }])),
      reasons: d.reasons,
      alerts: d.alerts,
      policy_version: decision.POLICY_VERSION,
      profile,
      source: 'shadow',
    };
    return { t, payload, latestClean, samples };
  }

  const signature = (p) => JSON.stringify([p.fan, p.mist, p.alerts.map((a) => [a.type, a.parameter, a.status])]);

  function publish(payload, t, force = false) {
    const sig = signature(payload);
    const due = force || !lastWritten || t - lastWritten.at >= REFRESH_MS || sig !== lastWritten.signature;
    if (!due || writeInFlight) return null;
    lastWriteResult = 'pending';
    writeInFlight = Promise.resolve()
      .then(() => writeGuarded(rtdb, deviceId, target, payload))
      .then(() => { lastWritten = { at: t, signature: sig }; lastWriteResult = 'ok'; })
      .catch((error) => { lastWriteResult = `fail(${error && error.code ? error.code : 'error'})`; })
      .finally(() => { writeInFlight = null; });
    return writeInFlight;
  }

  // One evaluation: decide, persist policy state, append a comparison line, publish if due.
  function tick() {
    const { t, payload, latestClean } = evaluate();
    lastDecision = { t, fan: payload.fan, mist: payload.mist, latestClean };
    fs.mkdirSync(recordingsDir, { recursive: true });
    writeFileAtomic(policyFile, JSON.stringify(policyState));
    const c = latestClean || {};
    fs.appendFileSync(compareFile, `${JSON.stringify({
      t, shadow_fan: payload.fan, shadow_mist: payload.mist,
      device_mode: c.device_mode ?? null, device_fan: c.device_fan ?? null, device_mist: c.device_mist ?? null,
      pm25: c.pm25 ?? null, co2: c.co2 ?? null, humidity: c.humidity ?? null, reasons: payload.reasons,
    })}\n`);
    return publish(payload, t);
  }

  function statusLine() {
    const t = now();
    const c = lastDecision && lastDecision.latestClean;
    const fresh = c && t - c.t_ms <= decisionCfg.device_stale_s * 1000;
    const line = `status device=${c ? (fresh ? 'fresh' : 'stale') : 'no-data'} last_counter=${c ? c.counter : '-'} `
      + `fan=${lastDecision ? (lastDecision.fan ? 'ON' : 'OFF') : '-'} mist=${lastDecision ? (lastDecision.mist ? 'ON' : 'OFF') : '-'} `
      + `write=${lastWriteResult}`;
    log(line);
    return line;
  }

  function start({ timers: useTimers = true } = {}) {
    const t = now();
    const warm = loadRecentEvents(recordingsDir, deviceId, t);
    history = warm.events;
    const last = history[history.length - 1];
    if (last) latest = { sensors: last.sensors ?? null, state: last.state ?? null };
    policyState = loadPolicyState(policyFile);
    log(`shadow service starting device=${deviceId} profile=${profile} warm_start_events=${history.length}`
      + `${warm.skipped ? ` skipped_lines=${warm.skipped}` : ''} target=forecast_shadow`);
    const onError = (error) => log(`listener_error ${error && error.code ? error.code : 'error'}`);
    unsubscribers = [
      rtdb.onValue(`devices/${deviceId}/sensors`, (v) => record('sensors', v), onError),
      rtdb.onValue(`devices/${deviceId}/state`, (v) => record('state', v), onError),
    ];
    if (useTimers) {
      timers.push(setInterval(() => { try { tick(); } catch (e) { log(`evaluate_error ${e && e.name}`); } }, EVALUATE_EVERY_MS));
      timers.push(setInterval(statusLine, STATUS_EVERY_MS));
    }
  }

  // Stop listeners and timers, write a final fan/mist OFF shadow record, flush state.
  async function stop() {
    for (const id of timers) clearInterval(id);
    timers.length = 0;
    for (const off of unsubscribers) off();
    unsubscribers = [];
    if (writeInFlight) await writeInFlight;
    const t = now();
    writeFileAtomic(policyFile, JSON.stringify(policyState));
    try {
      await writeGuarded(rtdb, deviceId, target, {
        fan: false, mist: false, calculated_at: t, reasons: ['service stopping'],
        policy_version: decision.POLICY_VERSION, profile, source: 'shadow',
      });
      lastWriteResult = 'ok';
    } catch (error) {
      lastWriteResult = `fail(${error && error.code ? error.code : 'error'})`;
    }
    log(`shadow service stopped write=${lastWriteResult}`);
  }

  return {
    start, stop, tick, statusLine, evaluate,
    get history() { return history; },
    get policyState() { return policyState; },
    get lastWriteResult() { return lastWriteResult; },
  };
}

// --- CLI ---

const USAGE = [
  `usage: node prediction-service.js --device <id> ${APPROVAL_FLAG} [--profile home|classroom|office]`,
  '',
  'SHADOW MODE: reads devices/<id>/sensors and devices/<id>/state, writes ONLY devices/<id>/forecast_shadow.',
  'Credentials as for firebase.js (FIREBASE_SERVICE_ACCOUNT_PATH / FIREBASE_SERVICE_ACCOUNT_JSON,',
  'FIREBASE_DATABASE_URL); if no credential variable is set, backend/serviceAccountKey.json is used when present.',
  'Recordings, comparison log and policy state go to backend/recordings/ (gitignored).',
].join('\n');

function parseArgs(argv) {
  const args = { device: null, approved: false, profile: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--device') args.device = argv[++i];
    else if (flag === APPROVAL_FLAG) args.approved = true;
    else if (flag === '--profile') args.profile = argv[++i];
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new Error(`unknown argument: ${flag}`);
  }
  return args;
}

function main(argv = process.argv.slice(2)) {
  let args;
  try { args = parseArgs(argv); } catch (error) { console.error(`${error.message}\n\n${USAGE}`); return 2; }
  if (args.help) { console.log(USAGE); return 0; }
  if (!args.device || !DEVICE_ID.test(args.device)) {
    console.error(`refusing to start: --device <id> is required (letters, digits, _ or -).\n\n${USAGE}`);
    return 2;
  }
  if (!args.approved) {
    console.error(`refusing to start: pass ${APPROVAL_FLAG} to confirm writes to devices/<id>/forecast_shadow.\n\n${USAGE}`);
    return 2;
  }
  const profilesDoc = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
  if (args.profile && !(profilesDoc.profiles || {})[args.profile]) {
    console.error(`refusing to start: unknown --profile.\n\n${USAGE}`);
    return 2;
  }
  const defaultKey = path.join(__dirname, 'serviceAccountKey.json');
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_PATH && !process.env.FIREBASE_SERVICE_ACCOUNT_JSON && fs.existsSync(defaultKey)) {
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH = defaultKey; // this process only
  }
  let rtdb;
  try {
    // Loaded only after the approval gate so a refused start never initialises Firebase.
    const { initFirebase } = require('./firebase');
    rtdb = firebaseAdapter(initFirebase().rtdb);
  } catch (error) {
    console.error(`firebase init failed (${error && error.name ? error.name : 'error'}); check credentials and FIREBASE_DATABASE_URL`);
    return 1;
  }
  const service = createService({ deviceId: args.device, rtdb, profilesDoc, profileName: args.profile });
  service.start();
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const hardExit = setTimeout(() => process.exit(1), 10000);
    service.stop().finally(() => { clearTimeout(hardExit); process.exit(0); });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return null;
}

if (require.main === module) {
  const code = main();
  if (code !== null) process.exitCode = code;
}

module.exports = {
  ALLOWED_WRITE_PATHS, APPROVAL_FLAG, REFRESH_MS, EVALUATE_EVERY_MS, HISTORY_MS,
  shadowPath, writeGuarded, firebaseAdapter, loadRecentEvents, loadPolicyState, aqiForecast,
  createService, parseArgs, main, recordingFile,
};
