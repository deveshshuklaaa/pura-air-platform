'use strict';
// Fan/mist decision policy on top of TPF (P1b, amended in P2 per owner decisions F1-F3, P2b go-live).
// Pure: state in -> state out, no I/O, no clock.
//
// decide(tpf, latestClean, policyState, now, profile, link)
//   -> { fan, mist, reason, reasons, alerts, nextPolicyState }
//   tpf          { pm25, pm10, co2, mq135 } evaluateParameter() outputs (missing entries allowed)
//   latestClean  newest ingest-clean.js sample (receipt time t_ms, humidity, device_fan, flags), or null
//   policyState  previous nextPolicyState, or initialPolicyState()
//   now          epoch ms (receipt clock of the evaluation)
//   profile      decision settings (resolveDecisionConfig); partial objects are merged over defaults
//   link         optional service context (P2b freshness baseline): { update_seen, attached_at_ms,
//                device_fan }. update_seen === false means no sensors.counter change has been received
//                since the listener attached (the first snapshot is a baseline only): hold the device's
//                fan, mist OFF, reason "waiting for device update"; after device_stale_s -> stale fail-safe.
//   model        optional forecast-model input (ai-client.js decisionInput): { p50_10, p50_30, trend } from a
//                fresh sidecar answer (<= 120 s old). undefined = no model configured (behaviour exactly as
//                before); null = model configured but unavailable: TPF only, reason "model unavailable".
//   reason       one short string for compact payloads; `reasons` keeps the full sentences.
//
// The fan/mist booleans have the shape of the SMART-mode `forecast` (contract §5). This module writes
// nothing; the P2 service publishes them to `forecast_shadow` only.
//
// Fan
//   ON after trigger_count consecutive evaluations with pm25/pm10 (mq135 only if mq135_drives_fan)
//   APPROACHING or EXCEEDED. OFF only when every fan parameter is below action * (1 - margin) and not
//   rising, continuously for release_hold_s. "Not rising" (F2, default): slope <= 0, or the trend stays
//   below action * (1 - margin) over release_hold_s; release_strict_slope = true keeps slope <= 0 only.
//   Minimum ON / OFF times hold ordinary changes. CO2 never drives the fan: it raises a `ventilate` alert.
// Forecast model (P3, AI sidecar)
//   A fresh model forecast whose p50 PM2.5 at 10 or 30 min is >= the pm25 action level and above the
//   current (smoothed) PM2.5 counts as ONE APPROACHING evaluation toward trigger_count, exactly like a TPF
//   parameter; while it holds, PM is not calm, so the fan is not released. It never switches the fan by
//   itself and is consulted only after the stale, waiting, warming-up and mist checks, so every rule
//   below (fail-safe, warm-up hold, minimum ON/OFF times, mist) applies unchanged. TPF stays the fallback
//   and the only CO2 path. Reason names the source, e.g. "forecast 30 min: 72".
// Missing data (F3, owner decision)
//   Device STALE (latestClean missing or no new sensors.counter for more than device_stale_s, measured on
//   receipt time): fan ON, mist OFF, reason "device data stale" (fail-safe; overrides minimum OFF).
//   Device FRESH but PM history insufficient: hold the SERVICE's own last published fan (persisted policy
//   state; none -> OFF), mist OFF, reason "service warming up". Never the device's reported state.fan: in
//   SMART the device follows `forecast`, so holding its echo made the service and the unit chase each other
//   (2 Dec live run: ~36 relay switches in ~3 min).
//   Minimum ON / OFF times apply to EVERY fan change except the stale fail-safe OFF -> ON.
//   During mist (F1): while mist is ON (policy or observed) and for settle_s + pm_sense_s after it, PM
//   samples are excluded by design; reason "PM unmeasured (mist)", fan unchanged. Afterwards the rules
//   above apply again.
// Mist (F1, owner decision)
//   OFF by default. May START only with fresh humidity < rh_low, the fan OFF and no PM trigger counting,
//   the post-mist window (settle_s + pm_sense_s) over, and every PM parameter (pm25, pm10) CLEAR, at or
//   below its warn level and not rising. Never at humidity >= rh_high or with humidity missing/stale.
//   Forced OFF after mist_max_on_s.
const { STATUS, PM_PARAMETERS } = require('./tpf');

const POLICY_VERSION = 'p3a-1';

const DEFAULTS = Object.freeze({
  trigger_count: 3,
  release_margin_fraction: 0.1,
  release_hold_s: 300,
  min_on_s: 300,
  min_off_s: 120,
  device_stale_s: 120,
  mq135_drives_fan: false,
  release_strict_slope: false,
  mist_enabled: false, // P2b owner decision: mist is OFF unless a profile enables it
  rh_low: 35,
  rh_high: 60,
  mist_max_on_s: 180,
  settle_s: 120,
  pm_sense_s: 60,
  humidity_max_age_s: 60,
});
const BOOLEAN_SETTINGS = new Set(['mq135_drives_fan', 'release_strict_slope', 'mist_enabled']);

const TRIGGERING = new Set([STATUS.APPROACHING, STATUS.EXCEEDED]);
const finite = (x) => typeof x === 'number' && Number.isFinite(x);

function resolveDecisionConfig(doc = null, profileName = null) {
  const flatten = (settings = {}) => Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, v && typeof v === 'object' ? v.value : v]));
  const base = flatten(doc && doc.decision && doc.decision.settings);
  const name = profileName || (doc && doc.default_profile);
  const profile = doc && doc.profiles && name ? doc.profiles[name] : null;
  if (doc && name && !profile) throw new RangeError(`unknown environment profile: ${name}`);
  const override = flatten(profile && profile.decision);
  return validateConfig({ ...DEFAULTS, ...base, ...override });
}

function validateConfig(cfg) {
  for (const [key, value] of Object.entries(cfg)) {
    if (!(key in DEFAULTS)) throw new RangeError(`unknown decision setting: ${key}`);
    if (BOOLEAN_SETTINGS.has(key)) { if (typeof value !== 'boolean') throw new TypeError(key + ' must be boolean'); continue; }
    if (!finite(value) || value < 0) throw new TypeError(`decision setting ${key} must be a finite number >= 0`);
  }
  if (!(cfg.rh_low < cfg.rh_high)) throw new RangeError('rh_low must be below rh_high');
  if (!Number.isInteger(cfg.trigger_count) || cfg.trigger_count < 1) throw new RangeError('trigger_count must be an integer >= 1');
  return cfg;
}

function initialPolicyState() {
  return {
    fan: false, mist: false, fan_changed_ms: null, fan_reason: null, pm_trigger_count: 0,
    release_since_ms: null, mist_on_since_ms: null, mist_off_ms: null, pm_contaminated_seen_ms: null,
  };
}

const isModel = (o) => o.parameter === 'forecast';
const label = (o) => (isModel(o) ? `forecast ${o.horizon_min} min: ${o.p50}` : `${o.parameter} ${o.status}`);
const describe = (o) => (isModel(o) ? `${label(o)} (model p50 >= action ${o.threshold_action}, rising)`
  : `${o.parameter} ${o.status}` + (finite(o.eta_s) ? ` (eta ${Math.round(o.eta_s)} s)` : ''));

// The model's APPROACHING-equivalent: p50 at 10 (else 30) min >= pm25 action and above the current
// smoothed PM2.5 (rising). The runtime's own trend word is used only when TPF has no current value.
function modelTrigger(model, pm25) {
  if (!model || typeof model !== 'object' || !pm25 || !finite(pm25.threshold_action)) return null;
  for (const h of [10, 30]) {
    const p50 = model[`p50_${h}`];
    if (!finite(p50) || p50 < pm25.threshold_action) continue;
    const rising = finite(pm25.current) ? p50 > pm25.current : model.trend === 'rising';
    if (rising) return { parameter: 'forecast', status: STATUS.APPROACHING, horizon_min: h, p50: Math.round(p50), threshold_action: pm25.threshold_action };
  }
  return null;
}

// F2: slope <= 0, or (unless strict) a trend that stays below action * (1 - margin) over release_hold_s.
function notRising(o, cfg) {
  if (!finite(o.current) || !finite(o.slope_per_min) || !finite(o.threshold_action)) return false;
  if (o.slope_per_min <= 0) return true;
  const floor = o.threshold_action * (1 - cfg.release_margin_fraction);
  return !cfg.release_strict_slope && o.current + o.slope_per_min * (cfg.release_hold_s / 60) < floor;
}

function decide(tpf, latestClean, policyState, now, profile = {}, link = null, model = undefined) {
  if (!finite(now)) throw new TypeError('now must be a finite epoch-ms number');
  const cfg = validateConfig({ ...DEFAULTS, ...profile });
  const outputs = tpf && typeof tpf === 'object' ? tpf : {};
  const prev = { ...initialPolicyState(), ...(policyState || {}) };
  const st = { ...prev };
  const reasons = [];
  const alerts = [];
  const s = (sec) => sec * 1000;

  // --- Fan ---
  const fanParams = cfg.mq135_drives_fan ? [...PM_PARAMETERS, 'mq135'] : PM_PARAMETERS;
  const fanOutputs = fanParams.map((p) => outputs[p]).filter(Boolean);
  const fromModel = modelTrigger(model, outputs.pm25);
  const triggering = [...fanOutputs.filter((o) => TRIGGERING.has(o.status)), ...(fromModel ? [fromModel] : [])];
  const pmInsufficient = PM_PARAMETERS.every((p) => !outputs[p] || outputs[p].status === STATUS.INSUFFICIENT_DATA);
  const latestT = latestClean && finite(latestClean.t_ms) ? latestClean.t_ms : null;
  const deviceStale = latestT === null || now - latestT > s(cfg.device_stale_s);
  // Mist observed on the unit (any source: this policy, POWER mode, ESP2 buttons) also blinds PM.
  if (latestT !== null && latestClean.pm_contaminated === true) st.pm_contaminated_seen_ms = latestT;
  const mistBlind = prev.mist
    || (prev.mist_off_ms !== null && now - prev.mist_off_ms < s(cfg.settle_s + cfg.pm_sense_s))
    || (st.pm_contaminated_seen_ms !== null && now - st.pm_contaminated_seen_ms < s(cfg.pm_sense_s));
  st.pm_trigger_count = triggering.length ? prev.pm_trigger_count + 1 : 0;

  let wantFan = prev.fan;
  let wantReason = prev.fan_reason;
  let failSafe = false; // stale fail-safe OFF -> ON: the only change that bypasses minimum ON/OFF times
  let mistForcedOff = false;
  let primary = null; // the short `reason`
  const waiting = link !== null && typeof link === 'object' && link.update_seen === false;
  const sinceAttach = waiting && finite(link.attached_at_ms) ? now - link.attached_at_ms : Infinity;
  if (waiting && sinceAttach <= s(cfg.device_stale_s)) {
    mistForcedOff = true;
    st.release_since_ms = null;
    if (typeof link.device_fan === 'boolean') {
      wantFan = link.device_fan;
      wantReason = 'device_hold';
    }
    primary = 'waiting for device update';
    reasons.push(`waiting for device update (the first snapshot after attaching is a baseline only): holding the device's fan ${typeof link.device_fan === 'boolean' ? (link.device_fan ? 'ON' : 'OFF') : `(unknown; keeping ${prev.fan ? 'ON' : 'OFF'})`}, mist OFF`);
  } else if (waiting || deviceStale) {
    wantFan = true;
    wantReason = 'device_stale';
    failSafe = true;
    mistForcedOff = true;
    st.release_since_ms = null;
    primary = 'device data stale';
    reasons.push(waiting
      ? `device data stale (no sensors.counter change since the service attached ${Math.round(sinceAttach / 1000)} s ago): fan ON, mist OFF (fail-safe)`
      : `device data stale (no new sensors.counter for more than ${cfg.device_stale_s} s): fan ON, mist OFF (fail-safe)`);
  } else if (pmInsufficient) {
    st.release_since_ms = null;
    if (mistBlind) {
      primary = 'PM unmeasured (mist)';
      reasons.push('PM unmeasured (mist): PM samples are excluded while mist is on and for '
        + `${cfg.settle_s} s settle + ${cfg.pm_sense_s} s sensing after it; fan unchanged`);
    } else {
      mistForcedOff = true;
      primary = 'service warming up';
      wantFan = prev.fan; // the service's own last published fan, never the device's echo of it
      reasons.push(`service warming up (PM history insufficient): holding the service's last fan ${prev.fan ? 'ON' : 'OFF'}, mist OFF`);
    }
  } else if (!prev.fan) {
    st.release_since_ms = null;
    if (st.pm_trigger_count >= cfg.trigger_count) {
      wantFan = true;
      wantReason = 'pm';
      primary = `fan on: ${label(triggering[0])}`;
      reasons.push(`${triggering.map(describe).join(', ')} for ${st.pm_trigger_count} consecutive evaluations: fan ON`);
    } else if (triggering.length) {
      primary = isModel(triggering[0]) ? `pending: ${label(triggering[0])}` : 'PM trigger pending';
      reasons.push(`${triggering.map(describe).join(', ')} (${st.pm_trigger_count}/${cfg.trigger_count} consecutive): fan not yet ON`);
    }
  } else {
    const calm = !fromModel && fanOutputs.length > 0 && fanOutputs.every((o) => finite(o.current) && finite(o.threshold_action)
      && o.current < o.threshold_action * (1 - cfg.release_margin_fraction) && notRising(o, cfg));
    if (!calm) {
      st.release_since_ms = null;
      primary = triggering.length === 1 && fromModel ? `fan on: ${label(fromModel)}` : 'fan on: PM not clear';
      if (triggering.length) reasons.push(`${triggering.map(describe).join(', ')}: fan stays ON`);
      else reasons.push(`PM not yet below action - ${cfg.release_margin_fraction * 100}% with a non-rising trend: fan stays ON`);
    } else {
      if (st.release_since_ms === null) st.release_since_ms = now;
      const calmFor = now - st.release_since_ms;
      if (calmFor >= s(cfg.release_hold_s)) {
        wantFan = false;
        primary = 'fan off: PM clear';
        reasons.push(`PM below action - ${cfg.release_margin_fraction * 100}% and not rising for ${Math.round(calmFor / 1000)} s: fan may turn OFF`);
      } else {
        primary = 'fan on: release hold';
        reasons.push(`PM calm for ${Math.round(calmFor / 1000)} s of ${cfg.release_hold_s} s: fan stays ON`);
      }
    }
  }
  if (!(failSafe && wantFan && !prev.fan) && wantFan !== prev.fan && prev.fan_changed_ms !== null) {
    const elapsed = now - prev.fan_changed_ms;
    if (prev.fan && elapsed < s(cfg.min_on_s)) {
      wantFan = true;
      primary = 'fan on: minimum ON time';
      reasons.push(`minimum ON time: fan stays ON (${Math.round(elapsed / 1000)} s of ${cfg.min_on_s} s)`);
    } else if (!prev.fan && elapsed < s(cfg.min_off_s)) {
      wantFan = false;
      primary = 'fan off: minimum OFF time';
      reasons.push(`minimum OFF time: fan stays OFF (${Math.round(elapsed / 1000)} s of ${cfg.min_off_s} s)`);
    }
  }
  if (wantFan !== prev.fan) {
    st.fan = wantFan;
    st.fan_changed_ms = now;
    st.release_since_ms = null;
    if (!wantFan) st.pm_trigger_count = 0;
  }
  st.fan_reason = st.fan ? wantReason : null;

  // --- CO2: alert only ---
  const co2 = outputs.co2;
  if (co2 && TRIGGERING.has(co2.status)) {
    alerts.push({
      type: 'ventilate', parameter: 'co2', status: co2.status, eta_s: finite(co2.eta_s) ? co2.eta_s : null,
      current: co2.current, threshold_action: co2.threshold_action,
    });
    reasons.push(`${describe(co2)}: ventilate alert (the purifier fan does not lower CO2); fan unchanged`);
  }
  const mq = outputs.mq135;
  if (!cfg.mq135_drives_fan && mq && TRIGGERING.has(mq.status)) {
    reasons.push(`${describe(mq)} (experimental, uncalibrated): not used for the fan`);
  }

  // --- Mist ---
  const humidity = latestT !== null && finite(latestClean.humidity) && now - latestT <= s(cfg.humidity_max_age_s)
    ? latestClean.humidity : null;
  // F1: every PM parameter CLEAR, at or below warn, and not rising.
  const pmKnownClean = PM_PARAMETERS.every((p) => {
    const o = outputs[p];
    return o && o.status === STATUS.CLEAR && finite(o.current) && finite(o.threshold_warn)
      && o.current <= o.threshold_warn && notRising(o, cfg);
  });
  const purification = st.fan || st.pm_trigger_count > 0;
  let wantMist = false;
  if (!cfg.mist_enabled) {
    reasons.push('mist disabled');
  } else if (mistForcedOff) {
    if (prev.mist) reasons.push('mist OFF: data fail-safe');
  } else if (prev.mist) {
    const onFor = now - prev.mist_on_since_ms;
    if (humidity === null) reasons.push('mist OFF: humidity missing or stale');
    else if (humidity >= cfg.rh_high) reasons.push(`mist OFF: RH ${humidity}% >= ${cfg.rh_high}%`);
    else if (purification) reasons.push('mist OFF: PM purification active');
    else if (onFor >= s(cfg.mist_max_on_s)) reasons.push(`mist OFF: maximum ${cfg.mist_max_on_s} s reached; mist-free PM sensing window follows`);
    else { wantMist = true; reasons.push(`mist stays ON (${Math.round(onFor / 1000)} s of ${cfg.mist_max_on_s} s, RH ${humidity}%)`); }
  } else if (humidity === null) {
    reasons.push('mist OFF: humidity missing or stale');
  } else if (humidity >= cfg.rh_high) {
    reasons.push(`mist OFF: RH ${humidity}% >= ${cfg.rh_high}%`);
  } else if (humidity >= cfg.rh_low) {
    reasons.push(`mist OFF: RH ${humidity}% not below ${cfg.rh_low}%`);
  } else if (purification) {
    reasons.push('mist OFF: PM purification active');
  } else if (prev.mist_off_ms !== null && now - prev.mist_off_ms < s(cfg.settle_s + cfg.pm_sense_s)) {
    reasons.push(`mist OFF: mist-free PM sensing window (${cfg.settle_s} s settle + ${cfg.pm_sense_s} s sensing)`);
  } else if (!pmKnownClean) {
    reasons.push('mist OFF: PM not known clean (every PM parameter must be CLEAR, at or below warn and not rising)');
  } else {
    wantMist = true;
    reasons.push(`RH ${humidity}% < ${cfg.rh_low}%: mist ON (at most ${cfg.mist_max_on_s} s)`);
  }
  if (wantMist !== prev.mist) {
    st.mist = wantMist;
    if (wantMist) { st.mist_on_since_ms = now; } else { st.mist_on_since_ms = null; st.mist_off_ms = now; }
  }

  if (model === null) reasons.push('model unavailable: TPF only');
  if (primary === null) {
    if (st.mist) primary = 'mist on: dry air';
    else if (alerts.length) primary = 'co2: ventilate';
    else if (model === null) primary = st.fan ? 'fan on, model unavailable' : 'PM clear, model unavailable';
    else primary = st.fan ? 'fan on' : 'PM clear';
  }
  return { fan: st.fan === true, mist: st.mist === true, reason: primary, reasons, alerts, nextPolicyState: st };
}

module.exports = { POLICY_VERSION, DEFAULTS, resolveDecisionConfig, initialPolicyState, decide, notRising, modelTrigger };
