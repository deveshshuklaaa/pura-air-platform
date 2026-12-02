'use strict';
// Threshold-proximity forecasting (TPF), Phase P1.
//
// Pure module: no I/O, no clock, no randomness. The caller passes samples, `now` and thresholds.
// firmware/lib/PuraCore/src/tpf.{h,cpp} implements the same algorithm; both are checked against
// firmware/test/fixtures/tpf_vectors.json. Any arithmetic change here must be mirrored there,
// in the same operation order, and the vectors regenerated (node scripts/tpf-vectors.js --write).
//
// Algorithm (per parameter):
//  0. Accept a sample only if t and value are finite, it is not flagged `invalid` or
//     `mist_contaminated`, t <= now, and t is strictly greater than the previous accepted t.
//     P1b (JS only, additive): PM samples (pm25/pm10) flagged `pm_contaminated` or `reboot_warmup`
//     by ingest-clean.js are ignored too. The edge C++ engine (dev1) expresses this as
//     kFlagMistContaminated; the shared vectors carry neither flag, so they are unaffected.
//  1. History: the most recent MAX_WINDOW_SAMPLES accepted samples (the edge ring-buffer contents).
//     Window: the part of the history with now - window_ms < t <= now.
//  2. Smooth the whole history causally: trailing median of 3 (the first two outputs reuse the first
//     full triple), then EWMA s_0 = m_0, s_i = alpha * m_i + (1 - alpha) * s_(i-1). Smoothing runs
//     over history older than the window so the EWMA is warmed up: restarting it at the first window
//     sample creates a false trend whenever that sample is noisy. current = last smoothed value.
//  3. INSUFFICIENT_DATA unless: n >= min_samples, span >= min_span_fraction * window_ms, the newest
//     sample is at most max_sample_age_ms old (addition to the P1 brief, so a dropout cannot keep
//     extrapolating old data), thresholds are known, and the time variance is non-zero.
//  4. Least squares on (x = (t - t_last) / 60000 min, y = smoothed): slope per minute, R^2.
//  5. confidence = clamp(R^2, 0, 1) * min(1, n / (2 * min_samples)); R^2 = 1 when y is constant.
//  6. EXCEEDED if current >= action. Otherwise, if slope > 0: eta_s = (action - current) / slope * 60,
//     APPROACHING if eta_s <= horizon and confidence >= min_confidence, else CLEAR. slope <= 0: CLEAR.
//  7. MQ135 (raw ADC counts, uncalibrated, never ppm): thresholds come from a rolling baseline, the
//     median of baseline samples in the last 24 h. A baseline sample is an accepted sample at least
//     mq135_baseline_interval_ms after the previous baseline sample. It needs a baseline span of
//     at least mq135_baseline_min_span_ms; warn = baseline * warn_ratio, action = baseline *
//     action_ratio. Output is always experimental: true.

const MINUTE_MS = 60000;
const MAX_WINDOW_SAMPLES = 128;
const MQ135_BASELINE_CAPACITY = 288; // 24 h at the 5-minute baseline interval

const DEFAULTS = Object.freeze({
  alpha: 0.3,
  window_ms: 5 * MINUTE_MS,
  min_samples: 20,
  min_span_fraction: 0.6,
  horizon_ms: 10 * MINUTE_MS,
  min_confidence: 0.5,
  max_sample_age_ms: MINUTE_MS,
  trigger_count: 3,
  release_margin_fraction: 0.1,
  release_hold_ms: 5 * MINUTE_MS,
  mq135_baseline_window_ms: 24 * 60 * MINUTE_MS,
  mq135_baseline_min_span_ms: 60 * MINUTE_MS,
  mq135_baseline_interval_ms: 5 * MINUTE_MS,
  mq135_warn_ratio: 1.5,
  mq135_action_ratio: 2.0,
});

const PARAMETERS = Object.freeze(['pm25', 'pm10', 'co2', 'mq135']);
const STATUS = Object.freeze({
  CLEAR: 'CLEAR', APPROACHING: 'APPROACHING', EXCEEDED: 'EXCEEDED', INSUFFICIENT_DATA: 'INSUFFICIENT_DATA',
});

const finite = (x) => typeof x === 'number' && Number.isFinite(x);

function resolveConfig(config = {}) {
  const cfg = { ...DEFAULTS, ...config };
  for (const [key, value] of Object.entries(cfg)) {
    if (!finite(value)) throw new TypeError(`tpf config ${key} must be a finite number`);
  }
  if (!(cfg.alpha > 0 && cfg.alpha <= 1)) throw new RangeError('alpha must be in (0, 1]');
  if (!(cfg.window_ms > 0 && cfg.min_samples >= 2 && cfg.trigger_count >= 1)) {
    throw new RangeError('window_ms > 0, min_samples >= 2 and trigger_count >= 1 are required');
  }
  if (cfg.min_samples > MAX_WINDOW_SAMPLES) throw new RangeError(`min_samples must be <= ${MAX_WINDOW_SAMPLES}`);
  if (cfg.mq135_baseline_window_ms > MQ135_BASELINE_CAPACITY * cfg.mq135_baseline_interval_ms) {
    throw new RangeError('mq135 baseline window exceeds the edge baseline capacity');
  }
  return cfg;
}

// PM parameters affected by mist and PMS warm-up (P1b cleaning flags, ingest-clean.js).
const PM_PARAMETERS = Object.freeze(['pm25', 'pm10']);

// Step 0. Samples: {t_ms, value, invalid?, mist_contaminated?, pm_contaminated?, reboot_warmup?},
// in arrival order. P1b (additive): for PM parameters, samples flagged `pm_contaminated` (mist on or
// settling) or `reboot_warmup` (PMS warm-up after a reboot) are also ignored. Without those flags,
// or for non-PM parameters, acceptance is exactly as in P1.
function acceptSamples(samples, now, parameter = null) {
  if (!Array.isArray(samples)) throw new TypeError('samples must be an array');
  const pm = PM_PARAMETERS.includes(parameter);
  const accepted = [];
  let lastT = -Infinity;
  for (const s of samples) {
    if (!s || !finite(s.t_ms) || !finite(s.value)) continue;
    if (s.invalid === true || s.mist_contaminated === true) continue;
    if (pm && (s.pm_contaminated === true || s.reboot_warmup === true)) continue;
    if (s.t_ms > now || s.t_ms <= lastT) continue;
    accepted.push({ t: s.t_ms, v: s.value });
    lastT = s.t_ms;
  }
  return accepted;
}

function median3(a, b, c) {
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  const m = hi < c ? hi : c;
  return lo > m ? lo : m;
}

// Step 2: trailing median of 3, then EWMA.
function smooth(values, alpha) {
  const n = values.length;
  const out = new Array(n);
  let s = 0;
  for (let i = 0; i < n; i += 1) {
    let m;
    if (n < 3) m = values[i];
    else { const j = i < 2 ? 2 : i; m = median3(values[j - 2], values[j - 1], values[j]); }
    s = i === 0 ? m : alpha * m + (1 - alpha) * s;
    out[i] = s;
  }
  return out;
}

// Step 4. Two-pass least squares; x in minutes relative to the newest sample.
function regression(times, ys) {
  const n = ys.length;
  const tLast = times[n - 1];
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) { sumX += (times[i] - tLast) / MINUTE_MS; sumY += ys[i]; }
  const xBar = sumX / n;
  const yBar = sumY / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = (times[i] - tLast) / MINUTE_MS - xBar;
    const dy = ys[i] - yBar;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  let r2 = syy === 0 ? 1 : (sxy * sxy) / (sxx * syy);
  if (r2 > 1) r2 = 1;
  if (r2 < 0) r2 = 0;
  return { slope, r2 };
}

function median(sorted) {
  const n = sorted.length;
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Step 7. Returns the baseline (raw ADC counts) or null when it is not yet established.
function mq135Baseline(accepted, now, cfg) {
  const kept = [];
  for (const s of accepted) {
    if (kept.length === 0 || s.t - kept[kept.length - 1].t >= cfg.mq135_baseline_interval_ms) kept.push(s);
  }
  const recent = kept.filter((s) => s.t > now - cfg.mq135_baseline_window_ms).slice(-MQ135_BASELINE_CAPACITY);
  if (recent.length === 0) return null;
  if (recent[recent.length - 1].t - recent[0].t < cfg.mq135_baseline_min_span_ms) return null;
  return median(recent.map((s) => s.v).sort((a, b) => a - b));
}

// Evaluates one parameter at `now` (epoch ms). thresholds: {warn, action} (ignored for mq135).
function evaluateParameter({ parameter, samples, now, thresholds = null, config = {}, source = 'server' }) {
  if (!PARAMETERS.includes(parameter)) throw new RangeError(`unknown parameter: ${parameter}`);
  if (!finite(now)) throw new TypeError('now must be a finite epoch-ms number');
  if (source !== 'server' && source !== 'edge') throw new RangeError('source must be server or edge');
  const cfg = resolveConfig(config);
  const accepted = acceptSamples(samples, now, parameter);
  const experimental = parameter === 'mq135';
  let th = null;
  if (experimental) {
    const baseline = mq135Baseline(accepted, now, cfg);
    if (baseline !== null) th = { warn: baseline * cfg.mq135_warn_ratio, action: baseline * cfg.mq135_action_ratio };
  } else if (thresholds) {
    if (!finite(thresholds.warn) || !finite(thresholds.action)) throw new TypeError('thresholds need finite warn/action');
    th = { warn: thresholds.warn, action: thresholds.action };
  }

  const history = accepted.slice(-MAX_WINDOW_SAMPLES);
  const smoothedHistory = smooth(history.map((s) => s.v), cfg.alpha);
  let first = 0;
  while (first < history.length && !(history[first].t > now - cfg.window_ms)) first += 1;
  const window = history.slice(first);
  const n = window.length;
  const times = window.map((s) => s.t);
  const smoothed = smoothedHistory.slice(first);
  const out = {
    parameter,
    current: n ? smoothed[n - 1] : null,
    threshold_warn: th ? th.warn : null,
    threshold_action: th ? th.action : null,
    slope_per_min: null,
    eta_s: null,
    status: STATUS.INSUFFICIENT_DATA,
    confidence: 0,
    experimental,
    window_s: cfg.window_ms / 1000,
    samples_used: n,
    computed_at: now,
    source,
  };
  if (n < cfg.min_samples || th === null) return out;
  if (times[n - 1] - times[0] < cfg.min_span_fraction * cfg.window_ms) return out;
  if (now - times[n - 1] > cfg.max_sample_age_ms) return out;
  const fit = regression(times, smoothed);
  if (!fit) return out;

  const current = out.current;
  out.slope_per_min = fit.slope;
  out.confidence = fit.r2 * Math.min(1, n / (2 * cfg.min_samples));
  if (current >= th.action) {
    out.status = STATUS.EXCEEDED;
  } else if (fit.slope > 0) {
    out.eta_s = ((th.action - current) / fit.slope) * 60;
    out.status = out.eta_s <= cfg.horizon_ms / 1000 && out.confidence >= cfg.min_confidence
      ? STATUS.APPROACHING : STATUS.CLEAR;
  } else {
    out.status = STATUS.CLEAR;
  }
  return out;
}

// --- Hysteresis helper (step 6 of the brief) ---

function initialHysteresis() {
  return { active: false, consecutive: 0, release_since_ms: null };
}

// Trigger after trigger_count consecutive APPROACHING/EXCEEDED evaluations. Release only after
// current < action - margin AND slope <= 0 held continuously for release_hold_ms. While active,
// INSUFFICIENT_DATA (or unknown thresholds) never releases: the fail-safe is to keep treating air.
function stepHysteresis(state, output, config = {}) {
  const cfg = resolveConfig(config);
  const next = { ...state };
  const triggering = output.status === STATUS.APPROACHING || output.status === STATUS.EXCEEDED;
  if (!next.active) {
    next.consecutive = triggering ? next.consecutive + 1 : 0;
    if (next.consecutive >= cfg.trigger_count) { next.active = true; next.release_since_ms = null; }
    return next;
  }
  const action = output.threshold_action;
  const calm = output.current !== null && output.slope_per_min !== null && action !== null
    && output.current < action - cfg.release_margin_fraction * action && output.slope_per_min <= 0;
  if (!calm) { next.release_since_ms = null; return next; }
  if (next.release_since_ms === null) next.release_since_ms = output.computed_at;
  if (output.computed_at - next.release_since_ms >= cfg.release_hold_ms) {
    next.active = false; next.consecutive = 0; next.release_since_ms = null;
  }
  return next;
}

// --- Environment profiles (data from backend/config/tpf-profiles.json, passed in by the caller) ---

function resolveThresholds(profilesDoc, profileName, parameter) {
  if (parameter === 'mq135') return null; // baseline-relative, see mq135Baseline
  const profile = profilesDoc && profilesDoc.profiles && profilesDoc.profiles[profileName];
  if (!profile) throw new RangeError(`unknown environment profile: ${profileName}`);
  const th = profile[parameter];
  if (!th || !finite(th.warn) || !finite(th.action) || !(th.warn < th.action)) {
    throw new RangeError(`profile ${profileName} has no valid ${parameter} warn < action`);
  }
  return { warn: th.warn, action: th.action };
}

module.exports = {
  DEFAULTS, PARAMETERS, STATUS, MAX_WINDOW_SAMPLES, MQ135_BASELINE_CAPACITY,
  PM_PARAMETERS, resolveConfig, acceptSamples, median3, smooth, regression, mq135Baseline, evaluateParameter,
  initialHysteresis, stepHysteresis, resolveThresholds,
};
