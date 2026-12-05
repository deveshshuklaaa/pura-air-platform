# PURA AIR: Firebase RTDB data contract (as flashed)

Source: ESP1 `esp1_codebase` working tree (31 Oct 2026 edits on top of commit `7025485`, 4 Aug 2026) and ESP2
`AirMonitor`. The owner confirms this build is flashed. The archive SHA-256 values match the repo-pinned ones.
Derived from reading the code, **not** from observing the device. No credentials appear in this document.

Device ID: `TEST-001`. Every path below is relative to `/devices/TEST-001`.

## 1. What ESP1 writes

All writes use `updateNode` (merge, not replace). They happen only while Firebase is ready (Wi-Fi up, auth OK).
Sensors are sampled every 1 s and uploaded every 5 s (latest value only).

### `sensors` (every 5 s)
| Field | Type | Meaning |
|---|---|---|
| `pm1`, `pm25`, `pm10` | int | PMS7003 **atmospheric** PM1.0 / PM2.5 / PM10, µg/m³ (frame bytes 8–13) |
| `co2` | float | SCD40 CO₂, ppm |
| `temperature` | float | SCD40, °C |
| `humidity` | float | SCD40, %RH |
| `mq135_raw` | int | Raw ADC count 0–4095. **Not a concentration.** |
| `counter` | int | Upload count since boot (starts at 1; resets on reboot) |
| `timestamp` | int | ESP `millis()` **uptime**, not a real date. Resets on reboot |

### `state` (every 5 s)
| Field | Type | Meaning |
|---|---|---|
| `aqi` | int | Device-computed index from instantaneous PM. **Ignored by the app and the prediction service**, which compute the Indian AQI (CPCB breakpoints) from `pm25`/`pm10` themselves |
| `aqi_scale` | string | `"NAQI"` in every recorded state event (2 Dec 2026). Earlier versions of this document called the scale US-EPA; that was wrong |
| `dominant_pollutant` | string | `"pm25"` or `"pm10"` |
| `co2`, `temperature`, `humidity`, `pm1`, `pm25`, `pm10` | as above | Copy of the latest readings |
| `fan`, `mist` | bool | ESP1's **belief** about the relays: last command sent to ESP2, or the last manual toggle ESP2 reported. Not an electrical confirmation |
| `mode` | string | `"ECO"` / `"POWER"` / `"SMART"` |
| `last_updated` | int | `millis()` uptime |

### `status` (every 5 s and every 30 s)
`online` (always `true`; **never set to false**, so it is useless for offline detection), `lastSeen` (uptime ms),
`firmware` (`"2.0.0"`), `device_type`.

### `controls` (only when the mode changes on ESP2's buttons)
`{ mode: "ECO"|"POWER"|"SMART", source: "device", updated_at: <uptime ms> }`.

## 2. What ESP1 reads

### `controls/mode` (streamed, so changes apply immediately)
- Accepted values: exactly `"ECO"`, `"POWER"`, `"SMART"` (case-sensitive string). **Anything else is ignored** (no change).
- On a change, ESP1 tells ESP2 the mode and applies the mode's outputs.
- On (re)connect, the stream delivers the current value, so the cloud mode is adopted after boot.
- There is **no cloud command for manual fan/mist ON/OFF.** Phones can only set the mode.

### `forecast` (polled every 5 s, **only in SMART mode**)
- ESP1 reads `forecast/fan` and `forecast/mist`. Both must be JSON **booleans** (`true`/`false`).
- If the node or either field is missing, ESP1 logs it and changes nothing (relays keep their last state).
- **There is no staleness check.** `calculated_at` is ignored. A stale forecast keeps driving the relays forever.
- ESP1 sends relay commands to ESP2 only when `fan`/`mist` **change** (or on entering SMART). A manual toggle on
  ESP2 stays in effect until the next change.
- Other fields (`aqi_10min`, `aqi_30min`, `calculated_at`, anything else) are not read by the device.

## 3. Mode behaviour
| Mode | Fan | Mist |
|---|---|---|
| ECO | ON | OFF |
| POWER | ON | ON |
| SMART | `forecast/fan` | `forecast/mist` |

Fan and mist are ON/OFF relays (ESP2 GPIO27 / GPIO14, active-high, OFF at ESP2 boot). There is no fan speed.
Modes in the patent text but **not** in firmware: Balanced, Idle. The ESP2 screen and buttons can change the mode
(it writes `controls/mode`) and toggle fan/mist manually (reported to ESP1, which updates `state.fan/mist`).

## 4. Data-quality rules for consumers (app, prediction service)
1. Use **receipt time** (server/client clock), never `timestamp`/`last_updated`/`lastSeen`.
2. Detect liveness from changes in `sensors/counter` (or `state/last_updated`). A `counter` drop means a reboot.
3. After a reboot: PM values are `0` for about 30 s (PMS warm-up). `co2`/`temperature`/`humidity` are `0.0` until the
   first SCD40 reading. **Treat these zeros as missing, not as clean air.**
4. When the SCD40 has no new reading, the previous value repeats. A repeated value is not proof of a fresh measurement.
5. **Mist contaminates PM.** PM readings while `state.mist == true`, and for a settle period afterwards (length not yet
   measured, placeholder 120 s), must be excluded from PM analysis.
6. `mq135_raw` is uncalibrated: use it only relative to its own baseline.
7. Do not use `state.aqi`. The product shows the Indian AQI (CPCB breakpoints) computed from PM2.5/PM10 as a live
   estimate (`backend/cpcb-aqi.js`, `lib/utils/cpcb_aqi.dart`).

## 5. Constraints on the prediction service (owner of `forecast`)
- Write `forecast` as one object: `{ fan: bool, mist: bool, aqi_10min, aqi_30min, calculated_at: <epoch ms>, ... }`.
  Extra fields are allowed and ignored by the device.
- In SMART mode, **`forecast/fan` and `forecast/mist` directly switch the real relays.** Develop against a shadow path
  (`forecast_shadow`) first. Switch to `forecast` only with owner approval.
- Because the device has no staleness check, the service must fail safe: prefer `mist:false` unless actively
  justified, never leave `mist:true` without an end time, and on clean shutdown write `{fan:false, mist:false}`. A crash
  cannot be covered server-side. A firmware staleness check is the real fix (dev1).
- Mist/PM separation (patent claims 7–8) can be partly done server-side in SMART mode: the service controls when
  mist runs, so it can alternate mist windows with PM-sensing windows. It cannot do this in POWER mode.

### 5.1 Forecast payload versions (`v`)
The device reads only `fan` and `mist`; every other field is for the app and for people. Full payload:
`docs/development/PREDICTION_SERVICE_RUNBOOK.md` §9.

| `v` | Added | Readers |
|---|---|---|
| `p2b-1` / `p2c-1` | `fan`, `mist`, `aqi_10min`, `aqi_30min`, `calculated_at`, `tpf{pm25,pm10,co2}{s,eta}`, `alerts`, `reason` | ESP1 (`fan`, `mist` only); root app Prediction card |
| `p3a-1` (current) | `fc` {`p10_10`, `p50_10`, `p50_30`, `p90_30`, `p50_60`: PM2.5 µg/m³ integers or null; `tta_min`: minutes to CPCB AQI 100 or null}, or `fc: null` when there is no fresh model answer. `cause`: a named cause (e.g. `"cooking"`) only when the model is sure, else null | New app (`app/`, `BACKEND=rtdb`) forecast and cause views; older readers ignore the new fields |

RTDB drops null fields, so readers treat a missing `fc`, `cause`, `aqi_*` or `eta` as null. The device's
behaviour is unchanged by `p3a-1`.

## 6. Production security rules (as shared by the owner, 2 Dec 2026)
| Path | Read | Write | Notes |
|---|---|---|---|
| `devices/$id/sensors`, `state`, `status` | signed in AND `device_access/<uid>/<id> == true` | any signed-in user | anyone can write fake readings |
| `devices/$id/controls` | any signed-in user | any signed-in user | validated: exactly `mode` (ECO/POWER/SMART), `source` (string), `updated_at` (number); other children rejected |
| `devices/$id/forecast` | any signed-in user | **nobody** (Admin SDK only) | the prediction service must use the Admin SDK |
| `device_access/$uid/$id` | own uid | **own uid** | self-service: any user can grant themselves read access |
| anything else (e.g. `forecast_shadow`) | no | no | Admin SDK only |

Consequences: anyone who signs up anonymously with the public API key (it ships in the APK) can switch the
purifier's mode, write fake sensor data and read every device. They cannot write `forecast`.
The root cause is that ESP1 signs in as a **new anonymous user on every boot**, so the rules can't recognise the
device. A real fix needs a fixed device identity (firmware), rules tied to it, and `device_access` writable only
by the backend's pairing flow. This is a joint change with dev1. Do not edit production rules alone.
The repo's `database.rules.json` is NOT these rules; emulator rule tests do not cover production.

## 7. Forecast freshness contract (pending dev1 flashing the staleness patch)
- With the patch, ESP1 trusts a forecast only after `calculated_at` CHANGES during the current SMART session, and
  falls back to fan ON / mist OFF if it has not changed for 120 s.
- The prediction service must therefore write `forecast` with a **new `calculated_at` (epoch ms) at least every
  30 s**, even when the decision is unchanged.
- Until the patch is flashed, the old behaviour applies (no staleness check). The service must fail safe (§5).

## 8. Resolved / open
- Resolved: `device_001` is an old prototype. Ignore it.
- Resolved: the flashed build is the 31 Oct working tree (owner-confirmed).
- Open: which login the app uses for `device_access` pairing in production. Device-identity hardening (§6).
