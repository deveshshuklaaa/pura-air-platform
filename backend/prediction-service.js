'use strict';
// PURA AIR prediction service (P2 shadow, P2b go-live).
//
// Reads devices/<id>/sensors and devices/<id>/state (read-only listeners), records every received event
// to backend/recordings (gitignored), evaluates ingest-clean -> tpf -> decision every 5 s and publishes a
// compact payload:
//   --shadow  devices/<id>/forecast_shadow only. The device never reads it: nothing can switch a relay.
//   --live    devices/<id>/forecast AND devices/<id>/forecast_shadow. In SMART mode the flashed ESP1
//             switches the real fan/mist relays from forecast/fan and forecast/mist (contract §2, §5).
//
// Safety:
// - WRITE_PATHS_BY_MODE is the single allow-list; writeGuarded() throws for any path not allowed in the
//   active mode. The live forecast node appears only in the `live` entry, behind --live and
//   --i-approve-live-forecast. Mist is refused in live mode unless --i-approve-live-mist.
// - Refuses to start (exit 2, Firebase never loaded) without --device, a mode and its approval flags.
// - Never logs credentials, the database URL or payloads. Status lines carry state words only.
// - History (FINAL-2): each completed minute is written as one Firestore doc
//   devices/<id>/history/<bucket_start_ms> through writeHistoryGuarded() in history.js, which allows
//   exactly HISTORY_WRITE_PATH (devices/<id>/history/<numeric id>). Failed writes are retried on later
//   ticks with one log line per failure. History accrues only while this service runs. --no-history
//   turns it off (no history store: nothing is written to Firestore).
// - Forecast and cause models (P3): ai-client.js runs the AI sidecar (ai-sidecar/sidecar.py). At most one
//   request per 60 s with the last 180 min of CLEANED samples (mist-contaminated and reboot warm-up PM sent
//   as null); a 3 s timeout restarts the sidecar with backoff; the 5 s loop never waits for it. An answer
//   older than 120 s is unavailable: decision.js then runs TPF only (reason "model unavailable").
//   The model only adds APPROACHING evaluations toward the trigger count (decision.js); every safety rule
//   is unchanged. --no-model runs without the sidecar (behaviour exactly as before the model).
// - Without dev1's ESP1 staleness patch (contract §7) a crashed live service leaves the relays in their
//   last state; the shutdown write sets fan:false, mist:false on every active path.
const fs = require('node:fs');
const path = require('node:path');
const { cleanSamples, toTpfSamples } = require('./ingest-clean');
const tpf = require('./tpf');
const decision = require('./decision');
const { cpcbAqi } = require('./cpcb-aqi');
const { buildForecast } = require('./forecast.js');
const hist = require('./history');
const ai = require('./ai-client');

const WRITE_PATHS_BY_MODE = Object.freeze({
  shadow: Object.freeze(['devices/<id>/forecast_shadow']),
  live: Object.freeze(['devices/<id>/forecast', 'devices/<id>/forecast_shadow']), // guarded live branch
});
const MODES = Object.keys(WRITE_PATHS_BY_MODE);
const FLAGS = Object.freeze({
  shadowWrite: '--i-approve-shadow-write',
  liveForecast: '--i-approve-live-forecast',
  liveMist: '--i-approve-live-mist',
});
const RECORDINGS_DIR = path.resolve(__dirname, 'recordings');
const PROFILES_FILE = path.resolve(__dirname, 'config', 'tpf-profiles.json');
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const EVALUATE_EVERY_MS = 5000;
// Contract §7: forecast.calculated_at must be refreshed at least every 30 s. With a 5 s evaluation tick a
// 25 s refresh keeps every interval within 25-30 s.
const REFRESH_MS = 25000;
const STATUS_EVERY_MS = 30000;
const HISTORY_MS = 30 * 60 * 1000;
const MODEL_HISTORY_MS = 180 * 60 * 1000; // the forecast runtime uses up to 180 min (features.MAX_HISTORY)
const MODEL_ALERT_AQI = 100; // CPCB AQI 100 = PM2.5 60 ug/m3, the pm25 action level
const FORECAST_POINTS = 60; // as durable-telemetry.js feeds buildForecast
const TPF_PARAMETERS = ['pm25', 'pm10', 'co2'];
const MAX_PAYLOAD_BYTES = 700;
// The only other write path (both modes, Firestore): devices/<id>/history/<numeric id>, guarded in history.js.
const HISTORY_WRITE_PATH = hist.HISTORY_WRITE_PATH;
const HISTORY_GRACE_MS = 5000; // a minute is complete 5 s after it ends (its last upload has arrived)
const HISTORY_MAX_PENDING = 180; // failed buckets kept for retry (3 h); older ones are dropped and logged
const STATUS_CODES = Object.freeze({ CLEAR: 'CLEAR', APPROACHING: 'APPROACHING', EXCEEDED: 'EXCEEDED', INSUFFICIENT_DATA: 'NO_DATA' });

function allowedWritePaths(mode, deviceId) {
  if (!MODES.includes(mode)) throw new Error('write refused: unknown mode');
  if (!DEVICE_ID.test(deviceId || '')) throw new Error('write refused: invalid device id');
  return WRITE_PATHS_BY_MODE[mode].map((p) => p.replace('<id>', deviceId));
}

// The only write entry point. Throws (before any I/O) for any path not allowed in `mode`.
function writeGuarded(rtdb, deviceId, mode, targetPath, value) {
  if (!allowedWritePaths(mode, deviceId).includes(targetPath)) {
    throw new Error(`write refused: ${targetPath} is not allowed in ${mode} mode`);
  }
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

// aqi_10min / aqi_30min from the existing buildForecast, on the Indian AQI (CPCB) of clean, uncontaminated PM.
function aqiForecast(samples, now) {
  const points = samples
    .filter((s) => !s.pm_contaminated && !s.reboot_warmup && s.pm25 !== null && s.pm10 !== null)
    .map((s) => ({ timestamp: s.t_ms, aqi: cpcbAqi({ pm25: s.pm25, pm10: s.pm10 }).aqi }))
    .filter((p) => typeof p.aqi === 'number')
    .slice(-FORECAST_POINTS);
  const f = points.length ? buildForecast(points, now, now) : null;
  return { aqi_10min: f ? f.aqi_10min : null, aqi_30min: f ? f.aqi_30min : null };
}

// Up to three short alert codes.
function alertCodes(d, outputs) {
  const codes = [];
  if (d.reason === 'device data stale') codes.push('DEVICE_STALE');
  if (['pm25', 'pm10'].some((p) => outputs[p] && outputs[p].status === 'EXCEEDED')) codes.push('PM_EXCEEDED');
  if (d.alerts.some((a) => a.type === 'ventilate')) codes.push('CO2_VENTILATE');
  return codes.slice(0, 3);
}

// Model request body: the last 180 min of cleaned samples on the receipt clock. PM the cleaner flags
// (mist contamination, reboot warm-up) is sent as null, as TPF ignores it.
function modelRequest(samples, t) {
  return {
    now_ms: t,
    alert_aqi: MODEL_ALERT_AQI,
    history: samples.filter((s) => s.t_ms >= t - MODEL_HISTORY_MS && s.t_ms <= t).map((s) => {
      const pmOk = !s.pm_contaminated && !s.reboot_warmup;
      return {
        ts_ms: s.t_ms, pm25: pmOk ? s.pm25 : null, pm10: pmOk ? s.pm10 : null, pm1: pmOk ? s.pm1 : null,
        co2: s.co2, temperature: s.temperature, humidity: s.humidity,
      };
    }),
  };
}

// The compact payload written to forecast / forecast_shadow (P2b, P3 adds fc and cause). Detail stays in
// the compare log. fc: model PM2.5 percentiles (ug/m3) and minutes to AQI 100, integers or null; null
// when no fresh model answer. cause: a named cause only when the model is sure, else null.
function compactPayload(d, outputs, aqi, t, answer = null) {
  return {
    fan: d.fan === true,
    mist: d.mist === true,
    aqi_10min: aqi.aqi_10min,
    aqi_30min: aqi.aqi_30min,
    calculated_at: t,
    tpf: Object.fromEntries(TPF_PARAMETERS.map((p) => {
      const o = outputs[p];
      const s = STATUS_CODES[o.status] || 'NO_DATA';
      return [p, { s, eta: s === 'APPROACHING' && Number.isFinite(o.eta_s) ? Math.round(o.eta_s) : null }];
    })),
    alerts: alertCodes(d, outputs),
    fc: ai.compactForecast(answer),
    cause: ai.compactCause(answer),
    reason: d.reason,
    v: decision.POLICY_VERSION,
  };
}

function createService(options) {
  const {
    deviceId, rtdb, mode = 'shadow', now = Date.now, recordingsDir = RECORDINGS_DIR, profilesDoc,
    profileName = null, log = (line) => console.log(line), onStop = null, historyStore = null, aiClient = null,
  } = options;
  const targets = allowedWritePaths(mode, deviceId);
  const profile = profileName || profilesDoc.default_profile;
  const thresholds = Object.fromEntries(TPF_PARAMETERS.map((p) => [p, tpf.resolveThresholds(profilesDoc, profile, p)]));
  const decisionCfg = decision.resolveDecisionConfig(profilesDoc, profile);
  const policyFile = path.join(recordingsDir, `${deviceId}-policy-state.json`);
  const compareFile = path.join(recordingsDir, `${deviceId}-shadow-compare.jsonl`);
  const stopFile = path.join(recordingsDir, `STOP-${deviceId}`);

  let history = [];
  let modelEvents = []; // the last MODEL_HISTORY_MS of events, for the AI sidecar only
  let latest = { sensors: null, state: null };
  let policyState = decision.initialPolicyState();
  let lastWritten = null; // { at, signature }
  let writeInFlight = null;
  let lastWriteResult = 'none';
  let lastDecision = null;
  let unsubscribers = [];
  const timers = [];
  // History buckets from the minute the service started; pending = completed but not yet written.
  let historyFrom = null;
  let lastHistoryBucket = -Infinity;
  const historyPending = new Map();
  let historyInFlight = null;
  let historyResult = historyStore ? 'none' : 'off';
  // Freshness baseline (P2b): the first sensors snapshot after attaching is a baseline only.
  const link = { attachedAt: null, baseline: undefined, updateSeenAt: null };

  function record(kind, value) {
    const t = now();
    if (kind === 'sensors') {
      latest.sensors = value;
      const counter = value && Number.isInteger(value.counter) ? value.counter : null;
      if (link.baseline === undefined) link.baseline = counter;
      else if (link.updateSeenAt === null && counter !== null && counter !== link.baseline) link.updateSeenAt = t;
    } else {
      latest.state = value;
    }
    const event = { received_at_ms: t, kind, sensors: latest.sensors, state: latest.state };
    fs.mkdirSync(recordingsDir, { recursive: true });
    fs.appendFileSync(recordingFile(recordingsDir, deviceId, t), `${JSON.stringify(event)}\n`);
    history.push(event);
    history = history.filter((e) => e.received_at_ms >= t - HISTORY_MS);
    if (aiClient) {
      modelEvents.push(event);
      if (modelEvents[0].received_at_ms < t - MODEL_HISTORY_MS - 60000) modelEvents = modelEvents.filter((e) => e.received_at_ms >= t - MODEL_HISTORY_MS);
    }
  }

  // Starts a model request when one is due (never waits), then returns the fresh answer or null.
  function modelAnswer(t) {
    if (!aiClient) return null;
    aiClient.request(() => modelRequest(cleanSamples(modelEvents, { settle_s: decisionCfg.settle_s }).samples, t));
    return aiClient.fresh(t);
  }

  function evaluate() {
    const t = now();
    const { samples } = cleanSamples(history, { settle_s: decisionCfg.settle_s });
    const latestClean = samples.length ? samples[samples.length - 1] : null;
    const outputs = {};
    for (const p of TPF_PARAMETERS) {
      outputs[p] = tpf.evaluateParameter({ parameter: p, samples: toTpfSamples(samples, p), now: t, thresholds: thresholds[p], source: 'server' });
    }
    const deviceFan = latest.state && typeof latest.state.fan === 'boolean' ? latest.state.fan : null;
    const answer = modelAnswer(t);
    const model = aiClient ? ai.decisionInput(answer) : undefined; // undefined = no model configured
    const d = decision.decide(outputs, latestClean, policyState, t, decisionCfg, {
      update_seen: link.updateSeenAt !== null, attached_at_ms: link.attachedAt, device_fan: deviceFan,
    }, model);
    policyState = d.nextPolicyState;
    const payload = compactPayload(d, outputs, aqiForecast(samples, t), t, answer);
    return { t, payload, d, outputs, latestClean, samples, modelStatus: aiClient ? (model ? 'fresh' : 'unavailable') : 'off' };
  }

  // Queues every newly completed minute (on stop: every minute so far) and writes the queue.
  function flushHistory(t, samples, { final = false } = {}) {
    if (!historyStore || historyFrom === null || historyInFlight) return historyInFlight;
    const beforeMs = final ? Infinity : hist.bucketStart(t - HISTORY_GRACE_MS); // minutes ended >= 5 s ago
    for (const doc of hist.buildBuckets(samples, { fromMs: Math.max(historyFrom, lastHistoryBucket + 1), beforeMs })) {
      historyPending.set(doc.timestamp, doc);
      lastHistoryBucket = Math.max(lastHistoryBucket, doc.timestamp);
    }
    while (historyPending.size > HISTORY_MAX_PENDING) {
      const oldest = Math.min(...historyPending.keys());
      historyPending.delete(oldest);
      log(`history_dropped bucket=${oldest}`);
    }
    if (!historyPending.size) return null;
    const docs = [...historyPending.values()];
    historyInFlight = Promise.all(docs.map((doc) => Promise.resolve()
      .then(() => hist.writeHistoryGuarded(historyStore, deviceId, hist.historyDocPath(deviceId, doc.timestamp), doc))
      .then(() => { if (historyPending.get(doc.timestamp) === doc) historyPending.delete(doc.timestamp); })
      .catch((error) => { log(`history_write_fail bucket=${doc.timestamp} code=${error && error.code ? error.code : 'error'}`); })))
      .then(() => { historyResult = historyPending.size ? `pending(${historyPending.size})` : 'ok'; })
      .finally(() => { historyInFlight = null; });
    return historyInFlight;
  }

  const signature = (p) => JSON.stringify([p.fan, p.mist, p.alerts]);

  function writeAll(payload) {
    return Promise.all(targets.map((p) => Promise.resolve().then(() => writeGuarded(rtdb, deviceId, mode, p, payload))));
  }

  function publish(payload, t) {
    const sig = signature(payload);
    const due = !lastWritten || t - lastWritten.at >= REFRESH_MS || sig !== lastWritten.signature;
    if (!due || writeInFlight) return null;
    lastWriteResult = 'pending';
    writeInFlight = writeAll(payload)
      .then(() => { lastWritten = { at: t, signature: sig }; lastWriteResult = 'ok'; })
      .catch((error) => { lastWriteResult = `fail(${error && error.code ? error.code : 'error'})`; })
      .finally(() => { writeInFlight = null; });
    return writeInFlight;
  }

  // One evaluation: check stop file, else decide, persist policy state, append compare line, publish if due.
  function tick() {
    if (fs.existsSync(stopFile)) {
      if (onStop) {
        onStop();
        return null;
      }
      return stop();
    }
    const { t, payload, d, outputs, latestClean, samples, modelStatus } = evaluate();
    lastDecision = { t, fan: payload.fan, mist: payload.mist, latestClean, modelStatus };
    fs.mkdirSync(recordingsDir, { recursive: true });
    writeFileAtomic(policyFile, JSON.stringify(policyState));
    const c = latestClean || {};
    fs.appendFileSync(compareFile, `${JSON.stringify({
      t, mode, shadow_fan: payload.fan, shadow_mist: payload.mist, reason: d.reason,
      device_mode: c.device_mode ?? null, device_fan: c.device_fan ?? null, device_mist: c.device_mist ?? null,
      device_update_seen: link.updateSeenAt !== null,
      pm25: c.pm25 ?? null, co2: c.co2 ?? null, humidity: c.humidity ?? null,
      tpf: Object.fromEntries(TPF_PARAMETERS.map((p) => [p, {
        status: outputs[p].status, eta_s: outputs[p].eta_s, confidence: outputs[p].confidence,
        current: outputs[p].current, samples_used: outputs[p].samples_used,
      }])),
      alerts: d.alerts, reasons: d.reasons, model: { status: modelStatus, fc: payload.fc, cause: payload.cause },
    })}\n`);
    const writes = [publish(payload, t), flushHistory(t, samples)].filter(Boolean);
    return writes.length ? Promise.all(writes) : null;
  }

  function statusLine() {
    const t = now();
    const c = lastDecision && lastDecision.latestClean;
    let device = 'no-data';
    if (link.updateSeenAt === null) device = t - link.attachedAt > decisionCfg.device_stale_s * 1000 ? 'stale' : 'waiting';
    else if (c) device = t - c.t_ms <= decisionCfg.device_stale_s * 1000 ? 'fresh' : 'stale';
    const line = `status mode=${mode} device=${device} last_counter=${c ? c.counter : '-'} `
      + `fan=${lastDecision ? (lastDecision.fan ? 'ON' : 'OFF') : '-'} mist=${lastDecision ? (lastDecision.mist ? 'ON' : 'OFF') : '-'} `
      + `write=${lastWriteResult} history=${historyResult} model=${aiClient ? aiClient.status(t) : 'off'}`;
    log(line);
    return line;
  }

  function start({ timers: useTimers = true } = {}) {
    const t = now();
    const warm = loadRecentEvents(recordingsDir, deviceId, t);
    history = warm.events;
    if (aiClient) {
      modelEvents = loadRecentEvents(recordingsDir, deviceId, t, MODEL_HISTORY_MS).events;
      aiClient.start();
      log(`model sidecar starting warm_start_events=${modelEvents.length}`);
    }
    const last = history[history.length - 1];
    if (last) latest = { sensors: last.sensors ?? null, state: last.state ?? null };
    policyState = loadPolicyState(policyFile);
    log(`prediction service starting mode=${mode} device=${deviceId} profile=${profile} mist_enabled=${decisionCfg.mist_enabled} `
      + `warm_start_events=${history.length}${warm.skipped ? ` skipped_lines=${warm.skipped}` : ''} `
      + `targets=${targets.map((p) => p.split('/').pop()).join(',')} history=${historyStore ? 'on' : 'off'}`);
    const onError = (error) => log(`listener_error ${error && error.code ? error.code : 'error'}`);
    link.attachedAt = t;
    historyFrom = hist.bucketStart(t);
    lastHistoryBucket = -Infinity;
    link.baseline = undefined;
    link.updateSeenAt = null;
    unsubscribers = [
      rtdb.onValue(`devices/${deviceId}/sensors`, (v) => record('sensors', v), onError),
      rtdb.onValue(`devices/${deviceId}/state`, (v) => record('state', v), onError),
    ];
    if (useTimers) {
      timers.push(setInterval(() => { try { tick(); } catch (e) { log(`evaluate_error ${e && e.name}`); } }, EVALUATE_EVERY_MS));
      timers.push(setInterval(statusLine, STATUS_EVERY_MS));
    }
  }

  // Stop listeners and timers, write a final fan/mist OFF record to every active path, flush state.
  async function stop() {
    for (const id of timers) clearInterval(id);
    timers.length = 0;
    if (aiClient) aiClient.stop();
    for (const off of unsubscribers) off();
    unsubscribers = [];
    if (writeInFlight) await writeInFlight;
    if (historyInFlight) await historyInFlight;
    const t = now();
    writeFileAtomic(policyFile, JSON.stringify(policyState));
    const { samples } = cleanSamples(history, { settle_s: decisionCfg.settle_s });
    await flushHistory(t, samples, { final: true });
    try {
      await writeAll({ fan: false, mist: false, calculated_at: t, alerts: [], reason: 'service stopping', v: decision.POLICY_VERSION });
      lastWriteResult = 'ok';
    } catch (error) {
      lastWriteResult = `fail(${error && error.code ? error.code : 'error'})`;
    }
    try { if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile); } catch { /* ignore */ }
    log(`prediction service stopped mode=${mode} write=${lastWriteResult}`);
  }

  return {
    start, stop, tick, statusLine, evaluate, targets,
    get history() { return history; },
    get policyState() { return policyState; },
    get lastWriteResult() { return lastWriteResult; },
  };
}

// --- CLI ---

const USAGE = [
  'usage: node prediction-service.js --device <id> --shadow --i-approve-shadow-write [--profile <name>]',
  '       node prediction-service.js --device <id> --live --i-approve-shadow-write --i-approve-live-forecast',
  '                                   [--i-approve-live-mist] [--profile <name>]',
  '       either form also takes [--no-model] (no AI sidecar: TPF only) and [--no-history] (no Firestore history).',
  '',
  '--shadow writes ONLY devices/<id>/forecast_shadow. --live writes devices/<id>/forecast (drives the relays',
  'in SMART mode) and devices/<id>/forecast_shadow. Live mode with mist_enabled=true also needs --i-approve-live-mist.',
  'Credentials as for firebase.js (FIREBASE_SERVICE_ACCOUNT_PATH / FIREBASE_SERVICE_ACCOUNT_JSON,',
  'FIREBASE_DATABASE_URL); if no credential variable is set, backend/serviceAccountKey.json is used when present.',
  'Recordings, comparison log and policy state go to backend/recordings/ (gitignored).',
].join('\n');

function parseArgs(argv) {
  const args = { device: null, shadow: false, live: false, approveShadow: false, approveLive: false, approveLiveMist: false, profile: null, help: false, model: true, history: true };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--device') args.device = argv[++i];
    else if (flag === '--shadow') args.shadow = true;
    else if (flag === '--live') args.live = true;
    else if (flag === FLAGS.shadowWrite) args.approveShadow = true;
    else if (flag === FLAGS.liveForecast) args.approveLive = true;
    else if (flag === FLAGS.liveMist) args.approveLiveMist = true;
    else if (flag === '--profile') args.profile = argv[++i];
    else if (flag === '--no-model') args.model = false;
    else if (flag === '--no-history') args.history = false;
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new Error(`unknown argument: ${flag}`);
  }
  return args;
}

// Returns { mode, profile } or { refuse: <message> }. Pure: no Firebase, no I/O besides the profile doc passed in.
function checkStart(args, profilesDoc) {
  if (!args.device || !DEVICE_ID.test(args.device)) return { refuse: '--device <id> is required (letters, digits, _ or -)' };
  if (args.shadow === args.live) return { refuse: 'choose exactly one of --shadow or --live' };
  if (!args.approveShadow) return { refuse: `pass ${FLAGS.shadowWrite} to confirm writes to devices/<id>/forecast_shadow` };
  if (args.profile && !(profilesDoc.profiles || {})[args.profile]) return { refuse: 'unknown --profile' };
  const profile = args.profile || profilesDoc.default_profile;
  if (args.live) {
    if (!args.approveLive) return { refuse: `--live drives the real relays in SMART mode: pass ${FLAGS.liveForecast}` };
    const cfg = decision.resolveDecisionConfig(profilesDoc, profile);
    if (cfg.mist_enabled && !args.approveLiveMist) return { refuse: `mist_enabled is true in profile ${profile}: pass ${FLAGS.liveMist} or disable mist` };
  } else if (args.approveLive || args.approveLiveMist) {
    return { refuse: 'live approval flags are only valid with --live' };
  }
  return { mode: args.live ? 'live' : 'shadow', profile };
}

function main(argv = process.argv.slice(2)) {
  let args;
  try { args = parseArgs(argv); } catch (error) { console.error(`${error.message}\n\n${USAGE}`); return 2; }
  if (args.help) { console.log(USAGE); return 0; }
  const profilesDoc = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
  const gate = checkStart(args, profilesDoc);
  if (gate.refuse) { console.error(`refusing to start: ${gate.refuse}.\n\n${USAGE}`); return 2; }
  const defaultKey = path.join(__dirname, 'serviceAccountKey.json');
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_PATH && !process.env.FIREBASE_SERVICE_ACCOUNT_JSON && fs.existsSync(defaultKey)) {
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH = defaultKey; // this process only
  }
  let rtdb;
  let historyStore;
  try {
    // Loaded only after the approval gate so a refused start never initialises Firebase.
    const { initFirebase } = require('./firebase');
    const fb = initFirebase();
    rtdb = firebaseAdapter(fb.rtdb);
    historyStore = args.history ? hist.firestoreHistoryStore(fb.firestore) : null;
  } catch (error) {
    console.error(`firebase init failed (${error && error.name ? error.name : 'error'}); check credentials and FIREBASE_DATABASE_URL`);
    return 1;
  }
  let stopping = false;
  let service;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const hardExit = setTimeout(() => process.exit(1), 10000);
    service.stop().finally(() => { clearTimeout(hardExit); process.exit(0); });
  };
  const aiClient = args.model ? ai.createAiClient({ log: (line) => console.log(line) }) : null;
  service = createService({ deviceId: args.device, rtdb, mode: gate.mode, profilesDoc, profileName: gate.profile, onStop: shutdown, historyStore, aiClient });
  service.start();
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return null;
}

if (require.main === module) {
  const code = main();
  if (code !== null) process.exitCode = code;
}

module.exports = {
  WRITE_PATHS_BY_MODE, HISTORY_WRITE_PATH, FLAGS, REFRESH_MS, EVALUATE_EVERY_MS, HISTORY_MS, MODEL_HISTORY_MS, MAX_PAYLOAD_BYTES, STATUS_CODES,
  allowedWritePaths, writeGuarded, firebaseAdapter, loadRecentEvents, loadPolicyState, aqiForecast, modelRequest,
  alertCodes, compactPayload, createService, parseArgs, checkStart, main, recordingFile,
};
