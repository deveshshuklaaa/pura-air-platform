'use strict';
// Phase P1b: cleaning of legacy ESP1 RTDB readings before TPF. Pure: no I/O, no clock.
//
// Input events are what a reader observed in RTDB: { received_at_ms, sensors, state }
// (docs/development/PURA_AIR_RTDB_CONTRACT.md §1). Rules (contract §4):
//  - Time is received_at_ms (receipt clock). Device timestamp / last_updated / lastSeen are never used.
//  - One sample per sensors.counter value: a repeated counter is the same upload. Reading values keep
//    the first receipt; state-derived fields (mist flags, device_*) take the newest state of that upload.
//  - Reboot = counter decrease. Also, as in the app, a first-seen counter <= 8 (<= 40 s of 5 s uploads)
//    is treated as a reboot back-dated by (counter - 1) * 5 s, so a recording that starts right
//    after boot does not read warm-up zeros as clean air.
//  - After a reboot: PM == 0 within pm_warmup_s (40 s) -> null; co2 / temperature / humidity == 0.0
//    until that field's first non-zero value -> null.
//  - Out-of-contract range or wrong type -> null. Values are never clamped or zero-filled.
//  - Flags: mist_active (state.mist === true); pm_contaminated (mist_active, or within settle_s after
//    mist turned off); reboot_warmup (within pm_warmup_s of a reboot).
//  - Device beliefs copied for the policy and the shadow comparison (P2, additive): device_fan /
//    device_mist (state.fan / state.mist when boolean, else null) and device_mode (ECO/POWER/SMART or null).

const DEFAULTS = Object.freeze({
  pm_warmup_s: 40,
  settle_s: 120, // PLACEHOLDER (contract §4.5): mist settle time not yet measured
  upload_interval_s: 5,
});

// Contract field types (§1) and sensor output ranges. Out of range -> null.
const RANGES = Object.freeze({
  pm1: { min: 0, max: 1000, integer: true }, // PMS7003 atmospheric, int ug/m3 (sensor max 1000)
  pm25: { min: 0, max: 1000, integer: true },
  pm10: { min: 0, max: 1000, integer: true },
  co2: { min: 0, max: 40000, integer: false }, // SCD4x output range, ppm
  temperature: { min: -10, max: 60, integer: false }, // SCD4x operating range, degC
  humidity: { min: 0, max: 100, integer: false }, // %RH
  mq135_raw: { min: 0, max: 4095, integer: true }, // 12-bit ADC count, not a concentration
});
const PM_FIELDS = ['pm1', 'pm25', 'pm10'];
const SCD_FIELDS = ['co2', 'temperature', 'humidity'];

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

function inRange(field, value) {
  const r = RANGES[field];
  if (!finite(value) || value < r.min || value > r.max) return null;
  if (r.integer && !Number.isInteger(value)) return null;
  return value;
}

// sensors first (it carries every field); state holds a copy of the same readings.
function pick(event, field) {
  const fromSensors = isObject(event.sensors) ? event.sensors[field] : undefined;
  if (fromSensors !== undefined && fromSensors !== null) return fromSensors;
  return isObject(event.state) ? event.state[field] : undefined;
}

function cleanSamples(events, options = {}) {
  if (!Array.isArray(events)) throw new TypeError('events must be an array');
  const cfg = { ...DEFAULTS, ...options };
  const ordered = events
    .map((e, index) => ({ e, index }))
    .filter(({ e }) => isObject(e) && finite(e.received_at_ms))
    .sort((a, b) => a.e.received_at_ms - b.e.received_at_ms || a.index - b.index);
  const stats = {
    events: events.length, samples: 0, dropped_no_time: events.length - ordered.length,
    dropped_no_counter: 0, duplicate_counter: 0, reboots: 0, nulled_warmup: 0, nulled_range: 0,
  };
  const samples = [];
  let lastCounter = null;
  let rebootAt = null;
  let nonZeroSinceReboot = new Set();
  let mistWasActive = false;
  let mistOffAt = null;

  for (const { e } of ordered) {
    const counter = isObject(e.sensors) ? e.sensors.counter : undefined;
    if (!Number.isInteger(counter) || counter < 1) { stats.dropped_no_counter += 1; continue; }
    if (counter === lastCounter) {
      // Same upload seen again (ESP1 writes sensors, then state). Reading values keep the first receipt;
      // state-derived fields follow the newest state of this upload, so mist/fan beliefs do not lag.
      stats.duplicate_counter += 1;
      if (isObject(e.state)) applyState(samples[samples.length - 1], e.state, e.received_at_ms);
      continue;
    }
    const t = e.received_at_ms;
    let reboot = false;
    if (lastCounter === null) {
      if (counter <= 8) {
        reboot = true;
        rebootAt = t - (counter - 1) * cfg.upload_interval_s * 1000;
      }
    } else if (counter < lastCounter) {
      reboot = true;
      rebootAt = t;
    }
    if (reboot) { stats.reboots += 1; nonZeroSinceReboot = new Set(); }
    lastCounter = counter;

    const rebootWarmup = rebootAt !== null && t - rebootAt <= cfg.pm_warmup_s * 1000;
    const sample = { t_ms: t, counter, reboot };
    for (const field of Object.keys(RANGES)) {
      const raw = pick(e, field);
      let value = inRange(field, raw);
      if (value === null && raw !== undefined && raw !== null) stats.nulled_range += 1;
      if (value === 0 && PM_FIELDS.includes(field) && rebootWarmup) { value = null; stats.nulled_warmup += 1; }
      if (SCD_FIELDS.includes(field) && value !== null) {
        if (value !== 0) nonZeroSinceReboot.add(field);
        else if (rebootAt !== null && !nonZeroSinceReboot.has(field)) { value = null; stats.nulled_warmup += 1; }
      }
      sample[field] = value;
    }

    sample.reboot_warmup = rebootWarmup;
    applyState(sample, isObject(e.state) ? e.state : {}, t);
    samples.push(sample);
  }

  // State-derived fields of a sample: mist flags and the device's beliefs.
  function applyState(sample, st, receivedAt) {
    const mistActive = st.mist === true;
    if (mistWasActive && !mistActive) mistOffAt = receivedAt;
    mistWasActive = mistActive;
    sample.mist_active = mistActive;
    sample.device_fan = typeof st.fan === 'boolean' ? st.fan : null;
    sample.device_mist = typeof st.mist === 'boolean' ? st.mist : null;
    sample.device_mode = ['ECO', 'POWER', 'SMART'].includes(st.mode) ? st.mode : null;
    sample.pm_contaminated = mistActive || (mistOffAt !== null && sample.t_ms - mistOffAt <= cfg.settle_s * 1000);
  }
  stats.samples = samples.length;
  return { samples, stats };
}

// Adapts clean samples to tpf.js input for one parameter. Null values are kept (tpf.js drops them)
// so the flags stay attached to their receipt times.
function toTpfSamples(samples, parameter) {
  return samples.map((s) => ({
    t_ms: s.t_ms, value: s[parameter === 'mq135' ? 'mq135_raw' : parameter],
    pm_contaminated: s.pm_contaminated, reboot_warmup: s.reboot_warmup,
  }));
}

module.exports = { DEFAULTS, RANGES, cleanSamples, toTpfSamples };
