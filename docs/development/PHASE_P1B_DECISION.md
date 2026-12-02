# PURA AIR Phase P1b: data cleaning and fan/mist decision policy

Date: 2 December 2026. Branch `wip/phase-3a-3c`, HEAD `cc48e5d`. Uncommitted.
Pure JavaScript, no Firebase. Not touched: `firmware/` (dev1-owned), rules, production data.
Authority: `docs/development/PURA_AIR_RTDB_CONTRACT.md`. Every setting below is a **PLACEHOLDER**.

## 1. Deliverables

| File | What |
| --- | --- |
| `backend/ingest-clean.js` (new) | `cleanSamples(events)` → `{samples, stats}`; `toTpfSamples(samples, parameter)` |
| `backend/tpf.js` (additive) | `acceptSamples(samples, now, parameter)` drops pm25/pm10 samples flagged `pm_contaminated` or `reboot_warmup`. Exports `PM_PARAMETERS` |
| `backend/decision.js` (new) | `decide(tpf, latestClean, policyState, now, profile)` → `{fan, mist, reasons, alerts, nextPolicyState}`; `initialPolicyState`, `resolveDecisionConfig`, `DEFAULTS` |
| `backend/config/tpf-profiles.json` | New `decision.settings`: 15 keys, each `{value, status: "PLACEHOLDER", meaning}` |
| `backend/scripts/forecast-eval.js` | `--tpf-synthetic` now also reports `actuation` (closed loop, synthetic). Existing output unchanged |
| Tests (new) | `test/ingest-clean.test.js` (7), `test/decision.test.js` (15), one test appended to `test/tpf-eval.test.js` |
| `backend/package.json` | New files added to `check` and `test` |
| `docs/product/REQUIREMENTS_TRACEABILITY.md` | Owner column; claims 7–8, 10, C++ reference status, security row |

## 2. Cleaning (`ingest-clean.js`)

- **Time.** `received_at_ms` only. The device `timestamp` / `last_updated` are never read. Events
  are sorted by receipt time, with input order breaking ties.
- **One sample per `sensors.counter`.** The first receipt wins; repeats are counted in
  `stats.duplicate_counter`. Events without an integer counter ≥ 1 or a receipt time are dropped
  and counted.
- **Reboot.** A reboot is a counter decrease. Addition, as in the app: a first-seen counter ≤ 8 is
  treated as a reboot back-dated by (counter − 1) × 5 s.
- **After a reboot.**
  - PM (pm1/pm25/pm10) == 0 within 40 s → null, with `reboot_warmup = true` for that whole 40 s.
  - co2/temperature/humidity == 0.0 until that field's first non-zero value → null.
- **Ranges.** Wrong type or out of range → null, never clamped or zero-filled. The contract gives
  types only, so the ranges are sensor output ranges:
  - PM: integers 0–1000 µg/m³ (PMS7003 maximum);
  - co2: 0–40000 ppm (SCD4x output range);
  - temperature: −10–60 °C (SCD4x operating range);
  - humidity: 0–100 %;
  - mq135_raw: integer 0–4095.
- **Field source.** `sensors` values are used first; the `state` copy only fills a missing field.
- **Flags.**
  - `mist_active` = `state.mist === true`; 1 or other strings are not true.
  - `pm_contaminated` = `mist_active`, or within `settle_s` (PLACEHOLDER 120) of the first receipt
    showing mist OFF.
  - `reboot_warmup` as above.

**TPF.** Existing behaviour is unchanged. The regenerated shared vectors are byte-identical to the
committed fixture, and all 25 `tpf.test.js` tests pass unedited. The C++ engine (dev1) was not
touched; its existing `kFlagMistContaminated` is the edge equivalent.

## 3. Decision policy (`decision.js`)

**Fan**
- **Trigger.** ON after `trigger_count` (3) consecutive evaluations in which pm25 or pm10 is
  APPROACHING/EXCEEDED. mq135 counts only with `mq135_drives_fan` (default false); otherwise its
  trigger appears only in `reasons`.
- **Release.** OFF only when every fan parameter is below action × (1 − 0.1) and **not rising**,
  continuously for `release_hold_s` (300). See finding F2.
- **Anti-chatter.** Minimum ON 300 s, minimum OFF 120 s.
- **CO2.** APPROACHING/EXCEEDED → `alerts: [{type: "ventilate", parameter: "co2", status, eta_s,
  current, threshold_action}]`. The fan is never changed for CO2.
- **PM INSUFFICIENT_DATA** (both pm25 and pm10): the previous fan state is kept up to 120 s, then
  fan ON (fail-safe) and mist OFF. Exception: see finding F1.

**Mist**
- Off by default.
- **Starts only when** all of these hold:
  - humidity is fresh (≤ 60 s old) and below `rh_low` (40);
  - the fan is off and no PM trigger is counting;
  - pm25 and pm10 are both CLEAR (known clean);
  - the post-mist lockout (`settle_s` + `pm_sense_s` = 180 s) has passed.
- **Never** with humidity ≥ `rh_high` (60), or with humidity missing or stale.
- **Forced OFF** after `mist_max_on_s` (300).
- A running mist stops when humidity reaches `rh_high`, humidity goes missing, or PM purification
  starts.

**Outputs**: `fan` and `mist` are JSON booleans (tested), and `reasons` are readable sentences. The
output is the contract §5 `forecast` shape. It is **not written anywhere**; P2 should use a
`forecast_shadow` path first.

## 4. Findings (design decisions to confirm)

| # | Finding | What was done |
| --- | --- | --- |
| F1 | **The mist cycle and the "PM INSUFFICIENT_DATA → fan ON after 2 min" rule conflict.** Excluding mist-contaminated PM makes TPF INSUFFICIENT about 60 s into every mist run (newest clean sample > 60 s old). Taken literally, every mist run would end at about 3 min with a forced fan run. The same happens when mist comes from POWER mode or the ESP2 buttons | PM gaps explained by mist do not start the fail-safe timer. This covers: the policy's own mist ON; `settle_s` + `pm_refill_s` (PLACEHOLDER 300) after it stops; and `pm_refill_s` after the last sample observed as `pm_contaminated`, whatever turned the mist on. Cost: during a mist cycle a real PM rise is invisible for up to `mist_max_on_s` + `settle_s` + about 200 s |
| F2 | **The literal release rule ("slope ≤ 0 for 5 min") almost never holds on flat, noisy air**: the fitted slope's sign is random. Synthetic, strict rule: the fan stayed ON for 290 of 300 fan-minutes in `dry_clean` | Default "not rising" = slope ≤ 0, **or** current + slope × hold (5 min) stays below action − margin. A real rise toward the threshold still blocks release (tested). `release_strict_slope: true` restores the literal rule (tested: it never releases on that signal) |
| F3 | **Cold start without history**: TPF needs about 3.3 min of samples, so the fail-safe turns the fan ON at 2 min, plus the 5 min minimum ON | Kept as specified. P2 should start the policy with backfilled history. All `dry_clean` and `co2_occupancy` fan minutes below (6 min per run) are this cold start |
| F4 | Mist restarts only after PM is known CLEAR, not merely after the 180 s lockout, because TPF needs about 200 s of clean samples to refill | Mist duty ≈ 42 % in synthetic dry air (125 of 300 min). The lockout alone governs only when PM data stays sufficient |
| F5 | Settle time | `settle_s` (120) must cover the real droplet settle time; the synthetic model uses 90 s. It has not been measured on the unit (contract §4.5) |

### Owner decisions (2 Dec 2026, implemented in P2, `POLICY_VERSION = "p2-decision-1"`)

These supersede the F1/F3 handling above. The §3 description and the §6 numbers are the P1b
originals; P2 numbers are in `PHASE_P2_SHADOW_SERVICE.md`.

| # | Decision | Implementation |
| --- | --- | --- |
| F1 | Mist may **start** only if every PM parameter (pm25, pm10) is CLEAR, current ≤ warn, and not rising (slope ≤ 0 or the F2 test). `mist_max_on_s` PLACEHOLDER **180**. After mist + `settle_s` + `pm_sense_s`, the normal missing-data rules apply again. While blind, reason **"PM unmeasured (mist)"** | `decide()`: the start check needs `threshold_warn` from TPF. The blind window is the policy's own mist ON or < `settle_s + pm_sense_s` after it, or < `pm_sense_s` after the last `pm_contaminated` sample (mist from any source). **`pm_refill_s` removed** |
| F2 | Keep the relaxed release as the default; `release_strict_slope` stays opt-in | Unchanged (`notRising()` is now shared by release and mist start) |
| F3 | Split the fail-safe. **Device data stale** (no new `sensors.counter` for more than 120 s, on receipt time) → fan ON, mist OFF, reason "device data stale". **Fresh device, insufficient history** → hold the device's `state.fan`, mist OFF, reason "service warming up". A cold start with fresh device data never forces the fan ON | `device_stale_s` (PLACEHOLDER 120) **replaces `pm_insufficient_hold_s`**. Staleness = latest clean sample's receipt time (`t_ms`, the first receipt of the newest counter). Both rules bypass min ON/OFF times. `ingest-clean.js` now carries `device_fan` / `device_mist` / `device_mode` (state of the same upload) |

Tests updated in `test/decision.test.js`:
- **Removed:** the old "insufficient → fan ON after 120 s" test, and the 300 s dry-air test, which was rewritten for 180 s.
- **Added:** stale fail-safe (120 s fresh, 121 s stale, no data stale, min OFF overridden, running mist stopped); warming-up hold (device fan ON/OFF/unknown); cold start never forces the fan (hand-built and real pipeline); F1 mist-start conditions (above warn, rising, slight rise, pm10, missing parameter).

## 5. Test results (exact)

| Command | Before (HEAD `cc48e5d`) | After |
| --- | --- | --- |
| `npm run check` | exit 0, 15 `node --check` targets | exit 0, 17 targets (+ `ingest-clean.js`, `decision.js`) |
| `npm test` | `tests 75 / pass 75 / fail 0` | `tests 98 / pass 98 / fail 0` |
| TPF vectors | — | `node scripts/tpf-vectors.js` output byte-identical to `firmware/test/fixtures/tpf_vectors.json` |

No existing test line changed. `tpf-eval.test.js` was only appended to: one test added, 0 lines
removed.

**Hand-worked cases**

| Area | Case |
| --- | --- |
| Cleaning | Reboot zeros at 10–50 s are null; PM 0 at 55 s is a value; co2 null until 610.5 at 60 s, then 0.0 is a value; humidity stays null |
| Cleaning | Duplicate counter, missing counter and missing time are all dropped |
| Cleaning | Seven out-of-range values are null; boundary values (1000, 0, 40000, −10, 0.5, 0) are kept |
| Cleaning | Mist ON 10–25 s: contaminated through 150 s, clear at 155 s; `mist: 1` is not mist |
| Cleaning | Counter 3 at 100 s gives a back-dated reboot at 90 s |
| TPF exclusion | 15 flagged of 30 → 15 used → INSUFFICIENT_DATA; unflagged control → EXCEEDED; CO2 unaffected |
| Decision | PM spike: fan OFF, OFF, (reset), OFF, OFF, ON at the 3rd consecutive evaluation |
| Decision | Decline: OFF at 330 s (calm from 30 s + 300 s hold); with a 60 s hold, min ON binds at 320 s |
| Decision | Rising, or above 31.5: never released |
| Decision | Min OFF: a trigger at 360 s waits until 450 s (OFF at 330 s + 120 s) |
| Decision | CO2: one ventilate alert with `eta_s` 360; EXCEEDED gives `eta_s` null; fan unchanged ON and OFF |
| Decision | Insufficient PM: OFF through 120 s, ON at 130 s, mist OFF; one sufficient PM parameter is enough |
| Decision | Dry air: mist 0–290 s, OFF at 300 s (max); lockout reason at 400 s; waiting-for-PM at 500 s; ON at 560 s; fan never forced. With clean PM all along, the lockout ends at exactly 480 s |
| Decision | Humid air, missing/stale humidity (60 s fresh, 61 s stale), purification active, mq135 flag off/on, boolean types, profile resolution |
| Pipeline | Mist-inflated PM (250) never turns the fan ON; the unflagged control does |
| Pipeline | Reboot zeros do not pull a real PM 60 below action |

## 6. Synthetic evaluation (`node scripts/forecast-eval.js --tpf-synthetic`, 5 seeds, SYNTHETIC ONLY)

The TPF-versus-reactive block is unchanged from P1: 45 events, 0 missed, median lead +490 s;
TPF 55 activations / 10 false alarms; reactive 74 / 15; debounced 45 / 0.

**Closed-loop actuation** (`actuation` block).
- Totals over 5 runs × 60 min per family.
- Invented model: mist and the 90 s after it add +200 µg/m³ to the PM reading.
- The fan does not change the air, so these numbers measure policy behaviour only.
- Reactive baseline: fan while the measured PM2.5 ≥ 35; mist whenever RH < 40 % and the fan is off.

| Family | Policy | Fan ON min | Mist ON min | Fan activations | PM samples excluded | Ventilate alerts | Truth PM2.5 ≥ 35 min |
| --- | --- | --- | --- | --- | --- | --- | --- |
| dry_clean (PM 10, RH 30 %) | TPF + decision | 30 | 125 | 5 | 1075 | 0 | 0 |
| | reactive | 273.33 | 27.5 | 165 | 0 | 0 | 0 |
| dry_cooking (spike to 80, RH 30 %) | TPF + decision | 177.67 | 55.67 | 10 | 459 | 0 | 131.67 |
| | reactive | 284.67 | 16.17 | 95 | 0 | 0 | 131.67 |
| humid_cooking (spike to 80, RH 70 %) | TPF + decision | 210.17 | 0 | 10 | 0 | 0 | 131.67 |
| | reactive | 132.83 | 0 | 8 | 0 | 0 | 131.67 |
| co2_occupancy (CO2 600 → 1600) | TPF + decision | 30 | 0 | 5 | 0 | 5 | 0 |
| | reactive | 0 | 0 | 0 | 0 | 0 | 0 |

**Reading the table** (still synthetic only):
- **Mist-blind reactive control chatters** in dry air: mist droplets read as PM, so the fan
  switches on, the mist stops, the fan stops and the mist restarts. That gives 165 fan
  activations and 273 fan-minutes with no real pollution. TPF + decision excludes the
  contaminated samples and cycles mist with sensing windows.
- **TPF + decision runs the fan longer than reactive on a real spike** (humid_cooking 210 vs
  133 min). It starts earlier (TPF lead) and releases later (5 min calm hold + min ON), and each
  run includes the 6 min cold start (F3).
- **The truth-exceedance column is the same for both policies** because the fan does not affect the
  simulated air.
- **Before F2:** with the literal release rule the TPF + decision fan totals were 290 / 284.33 /
  284.33 / 290 min (fan practically always ON).

## 7. What remains unproven

- **Every PLACEHOLDER value**: thresholds, `rh_low`/`rh_high`, `mist_max_on_s`, `settle_s`,
  `pm_sense_s`, `pm_refill_s`, K, margins, hold and minimum times. The real mist settle time and
  PMS warm-up length have not been measured.
- **Real-data behaviour of the whole chain.** There is no recording of the real unit yet. The
  closed-loop model (mist +200 µg/m³ for 90 s, fan without effect) is invented.
- **Whether the flashed ESP1 behaves as the contract says** when `forecast/fan`/`mist` change
  (contract §2: sent to ESP2 only on change), and whether ESP2 relays follow.
- **The trade-off in F1**: PM is blind during mist cycles (up to about 10 min with the placeholders).
  The F2 release rule and the cold-start fail-safe (F3) need owner decisions.
- **Not wired (P2)**: the service, the shadow path, writing `forecast` with a fresh `calculated_at`
  at least every 30 s (contract §7), and alert delivery. The security gaps (contract §6) and
  dev1's staleness patch remain joint/firmware work.
