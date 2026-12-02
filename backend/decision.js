'use strict';
// Phase P1b: fan/mist decision policy on top of TPF. Pure: state in -> state out, no I/O, no clock.
//
// decide(tpf, latestClean, policyState, now, profile) -> { fan, mist, reasons, alerts, nextPolicyState }
//   tpf          { pm25, pm10, co2, mq135 } evaluateParameter() outputs (missing entries allowed)
//   latestClean  newest ingest-clean.js sample (for humidity), or null
//   policyState  previous nextPolicyState, or initialPolicyState()
//   now          epoch ms (receipt clock of the evaluation)
//   profile      decision settings (resolveDecisionConfig), partial objects are merged over defaults
//
// The fan/mist booleans are what a SMART-mode service would write to `forecast` (contract §5). They
// switch real relays only in SMART mode, so nothing here writes anywhere; P2 wires it to a shadow path.
//
// Fan: ON after trigger_count consecutive evaluations with pm25/pm10 (mq135 only if mq135_drives_fan)
//   APPROACHING or EXCEEDED. OFF only when every fan parameter is below action * (1 - margin) and not
//   rising (slope <= 0, or its trend stays below that level over release_hold_s; release_strict_slope
//   = true keeps the brief's literal slope <= 0) continuously for release_hold_s. Minimum ON / OFF times hold any change. CO2 never
//   drives the fan (the unit filters, it does not ventilate): it raises a `ventilate` alert.
// PM INSUFFICIENT_DATA (both pm25 and pm10): keep the previous fan state up to pm_insufficient_hold_s,
//   then fan ON (fail-safe) and mist OFF. A gap caused by the policy's own mist cycle (mist ON, or within
//   settle_s + pm_refill_s after it), or by mist observed on the unit (latestClean.pm_contaminated, then
//   pm_refill_s), does not start that timer: excluding mist-contaminated PM makes TPF INSUFFICIENT by
//   design, and without this every mist run would end in a forced fan run.
// Mist: OFF by default. May start only with fresh humidity < rh_low, PM data sufficient and calm
//   (no PM purification), fan OFF, and the post-mist lockout (settle_s + pm_sense_s) over. Never at
//   humidity >= rh_high or with humidity missing/stale. Forced OFF after mist_max_on_s.
const { STATUS, PM_PARAMETERS } = require('./tpf');

const DEFAULTS = Object.freeze({
  trigger_count: 3,
  release_margin_fraction: 0.1,
  release_hold_s: 300,
  min_on_s: 300,
  min_off_s: 120,
  pm_insufficient_hold_s: 120,
  mq135_drives_fan: false,
  release_strict_slope: false,
  rh_low: 40,
  rh_high: 60,
  mist_max_on_s: 300,
  settle_s: 120,
  pm_sense_s: 60,
  pm_refill_s: 300, // TPF window: time for clean PM samples to refill after settling
  humidity_max_age_s: 60,
});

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
    if (key === 'mq135_drives_fan' || key === 'release_strict_slope') { if (typeof value !== 'boolean') throw new TypeError(key + ' must be boolean'); continue; }
    if (!finite(value) || value < 0) throw new TypeError(`decision setting ${key} must be a finite number >= 0`);
  }
  if (!(cfg.rh_low < cfg.rh_high)) throw new RangeError('rh_low must be below rh_high');
  if (!Number.isInteger(cfg.trigger_count) || cfg.trigger_count < 1) throw new RangeError('trigger_count must be an integer >= 1');
  return cfg;
}

function initialPolicyState() {
  return {
    fan: false, mist: false, fan_changed_ms: null, fan_reason: null, pm_trigger_count: 0,
    release_since_ms: null, pm_insufficient_since_ms: null, mist_on_since_ms: null, mist_off_ms: null,
    pm_contaminated_seen_ms: null,
  };
}

const describe = (o) => `${o.parameter} ${o.status}` + (finite(o.eta_s) ? ` (eta ${Math.round(o.eta_s)} s)` : '');

function decide(tpf, latestClean, policyState, now, profile = {}) {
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
  const triggering = fanOutputs.filter((o) => TRIGGERING.has(o.status));
  const pmInsufficient = PM_PARAMETERS.every((p) => !outputs[p] || outputs[p].status === STATUS.INSUFFICIENT_DATA);
  // Mist observed on the unit (any source: this policy, POWER mode, ESP2 buttons) also explains a gap.
  if (latestClean && latestClean.pm_contaminated === true && finite(latestClean.t_ms)) {
    st.pm_contaminated_seen_ms = latestClean.t_ms;
  }
  const mistCycleBlind = prev.mist
    || (prev.mist_off_ms !== null && now - prev.mist_off_ms < s(cfg.settle_s + cfg.pm_refill_s))
    || (st.pm_contaminated_seen_ms !== null && now - st.pm_contaminated_seen_ms < s(cfg.pm_refill_s));
  st.pm_trigger_count = triggering.length ? prev.pm_trigger_count + 1 : 0;

  let wantFan = prev.fan;
  let wantReason = prev.fan_reason;
  if (pmInsufficient) {
    st.release_since_ms = null;
    if (mistCycleBlind) {
      st.pm_insufficient_since_ms = null;
      reasons.push('PM data insufficient during the mist cycle (expected: mist-contaminated PM is excluded); fan unchanged');
    } else {
      if (st.pm_insufficient_since_ms === null) st.pm_insufficient_since_ms = now;
      const held = now - st.pm_insufficient_since_ms;
      if (held <= s(cfg.pm_insufficient_hold_s)) {
        reasons.push(`PM data insufficient for ${Math.round(held / 1000)} s: keeping fan ${prev.fan ? 'ON' : 'OFF'} (up to ${cfg.pm_insufficient_hold_s} s)`);
      } else {
        wantFan = true;
        wantReason = 'pm_insufficient';
        reasons.push(`PM data insufficient for more than ${cfg.pm_insufficient_hold_s} s: fan ON (fail-safe), mist OFF`);
      }
    }
  } else {
    st.pm_insufficient_since_ms = null;
    if (!prev.fan) {
      st.release_since_ms = null;
      if (st.pm_trigger_count >= cfg.trigger_count) {
        wantFan = true;
        wantReason = 'pm';
        reasons.push(`${triggering.map(describe).join(', ')} for ${st.pm_trigger_count} consecutive evaluations: fan ON`);
      } else if (triggering.length) {
        reasons.push(`${triggering.map(describe).join(', ')} (${st.pm_trigger_count}/${cfg.trigger_count} consecutive): fan not yet ON`);
      }
    } else {
      // "Not rising": slope <= 0, or (unless release_strict_slope) a trend that would still stay below
      // action - margin over the release hold. On flat, noisy air the fitted slope's sign is random, so
      // the strict rule alone almost never holds for 300 s and keeps the fan ON indefinitely (P1b eval).
      const calm = fanOutputs.length > 0 && fanOutputs.every((o) => {
        if (!finite(o.current) || !finite(o.slope_per_min) || !finite(o.threshold_action)) return false;
        const floor = o.threshold_action * (1 - cfg.release_margin_fraction);
        if (!(o.current < floor)) return false;
        if (o.slope_per_min <= 0) return true;
        return !cfg.release_strict_slope && o.current + o.slope_per_min * (cfg.release_hold_s / 60) < floor;
      });
      if (!calm) {
        st.release_since_ms = null;
        if (triggering.length) reasons.push(`${triggering.map(describe).join(', ')}: fan stays ON`);
        else reasons.push(`PM not yet below action - ${cfg.release_margin_fraction * 100}% with a non-rising trend: fan stays ON`);
      } else {
        if (st.release_since_ms === null) st.release_since_ms = now;
        const calmFor = now - st.release_since_ms;
        if (calmFor >= s(cfg.release_hold_s)) {
          wantFan = false;
          reasons.push(`PM below action - ${cfg.release_margin_fraction * 100}% and not rising for ${Math.round(calmFor / 1000)} s: fan may turn OFF`);
        } else {
          reasons.push(`PM calm for ${Math.round(calmFor / 1000)} s of ${cfg.release_hold_s} s: fan stays ON`);
        }
      }
    }
  }
  if (wantFan !== prev.fan && prev.fan_changed_ms !== null) {
    const elapsed = now - prev.fan_changed_ms;
    if (prev.fan && elapsed < s(cfg.min_on_s)) {
      wantFan = true;
      reasons.push(`minimum ON time: fan stays ON (${Math.round(elapsed / 1000)} s of ${cfg.min_on_s} s)`);
    } else if (!prev.fan && elapsed < s(cfg.min_off_s)) {
      wantFan = false;
      reasons.push(`minimum OFF time: fan stays OFF (${Math.round(elapsed / 1000)} s of ${cfg.min_off_s} s)`);
    }
  }
  if (wantFan !== prev.fan) {
    st.fan = wantFan;
    st.fan_changed_ms = now;
    st.fan_reason = wantFan ? wantReason : null;
    st.release_since_ms = null;
    if (!wantFan) st.pm_trigger_count = 0;
  }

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
  const humidity = latestClean && finite(latestClean.humidity) && finite(latestClean.t_ms)
    && now - latestClean.t_ms <= s(cfg.humidity_max_age_s) ? latestClean.humidity : null;
  const pmKnownCalm = PM_PARAMETERS.every((p) => outputs[p] && outputs[p].status === STATUS.CLEAR);
  const purification = st.fan || st.pm_trigger_count > 0;
  let wantMist = false;
  if (prev.mist) {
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
  } else if (!pmKnownCalm) {
    reasons.push('mist OFF: waiting for sufficient clean PM data');
  } else {
    wantMist = true;
    reasons.push(`RH ${humidity}% < ${cfg.rh_low}%: mist ON (at most ${cfg.mist_max_on_s} s)`);
  }
  if (wantMist !== prev.mist) {
    st.mist = wantMist;
    if (wantMist) { st.mist_on_since_ms = now; } else { st.mist_on_since_ms = null; st.mist_off_ms = now; }
  }

  return { fan: st.fan === true, mist: st.mist === true, reasons, alerts, nextPolicyState: st };
}

module.exports = { DEFAULTS, resolveDecisionConfig, initialPolicyState, decide };
