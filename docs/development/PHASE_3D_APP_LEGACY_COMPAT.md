# PURA AIR Phase 3D-App: legacy RTDB compatibility in the Flutter app

Date: 1 December 2026 (Asia/Calcutta). Branch: `wip/phase-3a-3c`, HEAD `4c38a9c`.
Scope: Flutter app only. No commit, push, deploy, production Firebase read/write, app run
against production, control-panel use, rules/backend/firmware change or dependency change.

## 1. Problem (from Phase 3D-A, verified there)

The only live path is legacy ESP1 → RTDB `devices/TEST-001/{sensors,state,forecast,status}` →
app. Legacy payloads have no `event_id`. Their `timestamp` / `last_updated` / `lastSeen` are
ESP32 `millis()` **uptime**, and `counter` counts uploads since boot. ESP1 rewrites them about
every 5 s. Before this phase the app:

- passed uptime to `telemetryTime()` and got a 1970 date, so the device always showed
  **Offline**;
- gated the forecast on `source_event_id == state.event_id`, so a legacy forecast never showed;
- read history only from Firestore, which legacy firmware never writes, so history was empty;
- did not show PM1. MQ135 raw was read only from `/state`, and legacy firmware writes it to
  `/sensors`.

## 2. Legacy detection rule

`isLegacyTelemetry(state)` in `lib/models/legacy_telemetry.dart`. A live `/state` map is
**legacy if and only if**:

1. it has no non-empty string `event_id`, **and**
2. its device time (`timestamp`, else `last_updated`) is a finite number with
   `0 <= t < 1e12` ms.

1e12 ms is about 31.7 years of uptime, or 9 Sep 2001 as an epoch. Every telemetry v2
timestamp is an epoch value far above it, and v2 always carries `event_id`. Everything else goes
through the unchanged v2 mapping: an empty map, a map with no numeric time, a string time, an
`event_id` with any time, or an epoch-sized time without `event_id`. Uptime is never converted
to a date: for legacy state, `measuredAt` and `receivedAt` stay `null`.

## 3. Legacy freshness: app receipt time of observed changes

`LegacyFreshnessTracker` is held per device by `FirestoreDeviceRepository` (it is created when
the first legacy `/state` arrives and dropped if the state turns v2 or the device is removed).
It watches `state.last_updated` and `sensors.counter`, and only compares their values for
equality. It stamps each change with the **client** clock (`DateTime.now()` at event receipt).

| Situation | Status | UI |
| --- | --- | --- |
| First value of a field (baseline), or a field going from absent to present | `checking` | "Checking — waiting for the device to send a new reading"; chip/card **Checking** (amber), neither Online nor Offline |
| One change of a field so far | `checking` | same |
| The same field has changed a **second** time, last change ≤ 2 min ago | `fresh` | **Online**; "Updated Xs ago (app receipt time)" |
| Proven, but last change > 2 min ago | `stale` | **Offline**; "Stale / offline — last measurements are not current" + "Updated … ago (app receipt time)" |
| Still unproven 2 min after the first observation | `stale` | **Offline**; "No new reading received since the app connected." |

Why the **second** change is required: the first `onValue` event can come from the RTDB
client cache, and the server's latest value then replaces it. That is one "change", even if the
device died long ago. Only a further change proves that a device is still writing. Changes are
counted **per field**, because one ESP1 upload cycle updates both `/state.last_updated` and
`/sensors.counter`. Those two together must not count as two changes. With 5 s uploads,
`fresh` is reached about 5–10 s after the listener attaches. A reboot (uptime/counter reset) is
also a change. The 2-minute threshold is the existing v2 value, and the repository's existing
10-second timer keeps re-evaluating it while the streams are silent.

`Device.lastSeen` is the app receipt time of the last change, or the epoch-0 "unavailable"
sentinel while checking. It is never device time. `Device.statusLabel` / `Device.checking`
were added. For v2, `checking` is always false and the label is exactly the old
`online ? 'Online' : 'Offline'`.

## 4. PM1 and MQ135 raw (verified, not duplicated)

Before this phase: PM1 was not shown anywhere. MQ135 was shown for v2 as "MQ-135 raw (ADC
counts)" from `/state.mq135_raw`. Legacy firmware writes `mq135_raw` (and `counter`) only to
`/sensors`.

- Legacy dashboard: one **PM1** card (`state.pm1`, falling back to `sensors.pm1`) and one card
  labelled **"MQ135 raw (0–4095), not a gas concentration"** (`state.mq135_raw` ??
  `sensors.mq135_raw`, same integer 0..4095 validation). There is exactly one MQ card and one
  PM1 card (widget-tested).
- The v2 dashboard is unchanged. It keeps its MQ label and has no PM1 card, so that v2
  presentation stays the same. Adding PM1 to v2 is a separate decision.
- PM field names, units and labels are not changed (firmware variant unconfirmed, 3D-A N2).
- To get `/sensors`, the repository attaches a **read-only** `onValue` listener to
  `devices/<id>/sensors` **only after a legacy `/state` is seen**. v2 devices never subscribe to
  it. A denied/failed `/sensors` read does **not** set a device error. It only leaves MQ135/PM1
  fallback/counter unavailable, and freshness then relies on `last_updated` alone. Note: the
  repo's `database.rules.json` has no read rule for `sensors`, so under those rules this read
  is denied. The production rules were not read (by rule) and evidently differ, because legacy
  ESP1 writes with anonymous auth.

## 5. Legacy forecast gating

`legacyForecast(forecast, now)`: `aqi_10min` / `aqi_30min` are shown only if all of these hold:

- `calculated_at` is an integer epoch-ms on or after **2024-01-01T00:00:00Z**;
- `calculated_at` is within **15 minutes** of the client clock, either direction;
- at least one value is in 0..500 (rounded).

The v2 `source_event_id` match and `indicator_version` check are not applied to legacy, because
legacy state has no event to match. Who writes the live `/forecast`, and with which fields, is
unknown (3D-A N7, production not read). When shown, the section is titled **"Prototype trend
estimate"** ("10-minute prototype trend estimate: N"), with its calculation time. Otherwise the
whole section is hidden. Forecast `fan` / `mist` booleans are **never read or displayed**; they
are actuator hints for legacy SMART mode, not predictions. The legacy AQI trend delta stays
`null`.

## 6. History for a legacy device

History screen and dashboard history section. For a legacy device, an empty Firestore history
**or** a history read error shows **"No history recorded by this device's current firmware"**,
not an empty chart, "No measured history yet." or an error. If older Firestore records exist
(from other firmware), they are charted under a note saying the current firmware records no
history. Loading still shows the spinner. v2 behaviour is unchanged.

## 7. Unchanged (by requirement)

- Control writes (`updateControls` → `devices/<id>/controls` set), RTDB/Firestore write paths,
  rules, backend, firmware, telemetry contract, field semantics and PM labels. (The control panel
  *screen* is now gated for legacy devices: see §12.)
- Legacy `aqi` stays **Unavailable**, exactly as before. The v2 mapping already ignored it
  without `indicator_version`. Whether to show the firmware's local AQI was an open
  product decision. **Superseded (FINAL-2):** the firmware AQI is never shown; the card shows the Indian AQI
  (CPCB breakpoints) estimated from live PM. The firmware labels its value `NAQI` (`state.aqi_scale`).
- ~~Legacy `mode`/`fan`/`mist` mapping into the snapshot is the same expression as before.~~
  **Superseded by §12.** That mapping invented values (`AUTO` unless `MANUAL`, fan level 1 from an
  absent `fan_level`, `mist == true` only) and fed a control panel that writes a protocol the
  legacy ESP1 does not read, while the device could now show **Online**.
- Telemetry v2: `mapTelemetryDevice` runs the original code path unchanged whenever
  `isLegacyTelemetry` is false. The new `sensors` / `legacyTracker` parameters are ignored there
  (asserted for both the physical-phone and emulator fixtures). The v2 dashboard, history,
  status chip and device card render exactly as before (the v2 status label/colour expressions
  are equivalent when `checking` is false).

## 8. Files

Modified: `lib/models/device.dart`, `lib/models/device_snapshot.dart`,
`lib/models/telemetry_reading.dart`, `lib/repositories/firestore_device_repository.dart`,
`lib/screens/device_dashboard_screen.dart`, `lib/screens/history_screen.dart`,
`lib/screens/home_shell.dart`, `lib/widgets/device_card.dart`, and (§12 fix)
`lib/screens/control_panel_screen.dart` (CRLF kept).
New (LF): `lib/models/legacy_telemetry.dart`, `test/legacy_telemetry_test.dart`,
`test/legacy_controls_test.dart` (§12), this file.
Existing tests were not edited. CRLF/LF line endings of modified files were preserved.

## 9. Test evidence

| Command | Result |
| --- | --- |
| `flutter analyze --no-pub` | `No issues found! (ran in 18.6s)` (after the final change; first run 97.3s, also clean) |
| `flutter test --no-pub` | `+49: All tests passed!` (baseline 26 → 49; 23 new, 0 existing changed). After the §12 fix: see §12 |
| `git -c core.autocrlf=true diff --check` | exit 0 |

New tests (`test/legacy_telemetry_test.dart`):

- **Detection (3):** the legacy shape; both v2 fixtures are never legacy; ambiguous/malformed
  states fall through (event_id + small time, epoch time without event_id, string, negative,
  NaN, empty, null).
- **Freshness state machine (7):** baseline = checking; absent→present is not a change; one
  change is still checking; state+sensors of one cycle do not combine; checking → fresh → stale
  at exactly 2 min / 2 min 1 s; identical values never refresh, and a reboot reset does;
  unproven goes stale after 2 min.
- **Forecast gating (4):** recent plausible epoch is shown (rounded); uptime, pre-2024, ±16 min,
  fractional, string and null are hidden; fan/mist-only and out-of-range values are hidden;
  mapped device carries only gated values.
- **Legacy mapping (4):** no date from uptime, `Checking` label, PM1/MQ from `/sensors`, AQI
  stays null; fresh uses app receipt time/age, while error and stale are offline; no tracker
  means checking; MQ validation is unchanged.
- **v2 invariance (1):** physical-phone and emulator fixtures map identically with or without
  legacy arguments, and are never legacy.
- **Widgets (4):** physical-phone fixture (v2) dashboard keeps the v2 MQ label, has no PM1, shows
  the v2 forecast text, no legacy text; legacy dashboard in checking has no 1970/"Measured",
  shows PM1 and the MQ135 label once, no forecast, and the legacy history message; fresh "Updated
  12s ago (app receipt time)", gated trend estimate with no fan/mist text, then stale "Updated
  3m 0s ago"; legacy History screen for empty and error.

Fixture note: `physical-telemetry-fixture.json` is **simulator-generated telemetry v2** (it is
labelled "SIMULATED TEST DATA"), not a legacy capture. The legacy maps in the tests use that
fixture's measurements in the legacy field set from 3D-A §3.2. That shape is
**source-derived**: no captured production legacy payload exists in the repo.

## 10. Still needs hardware / live verification

- App against the live `TEST-001` legacy unit (not done: no run against production by rule).
  Confirm that `Checking` → `Online` happens within about 10 s, that unplugging ESP1 gives
  `Offline` after about 2 min, and that power-cycling it recovers.
- Whether production RTDB rules let a signed-in member read `/devices/TEST-001/sensors`. If
  they do not, MQ135 shows Unavailable and freshness uses `last_updated` only.
- What the live `/forecast` contains, and who writes it (3D-A N7). Whether `calculated_at` is a
  real epoch.
- Real ESP1 cadence and whether RTDB `updateNode` with unchanged values fires events. Freshness
  depends on `last_updated` (uptime) advancing each upload.
- Which ESP1 firmware variant is flashed (3D-A N2). If the 4 Aug variant runs, the PM channels
  are mislabelled upstream. The app deliberately does not relabel them.
- Client clock skew affects only the "Updated Xs ago" age and the 15-minute forecast window.

## 11. Workspace note

During this phase, `backend/.gitignore`, `backend/package.json` and four untracked
`backend/scripts|test/{forecast-eval,sensor-recorder}*` files appeared as changed/new. They were
**not written by this phase**; another concurrent session or the user changed them. They were
left untouched and are not covered by the evidence above.

## 12. Fix: legacy devices are read-only in the app

> **Superseded by §13 (2 Dec 2026).** The flashed-firmware contract shows that ESP1 *does* read
> `controls/mode`. Legacy devices now get mode-only controls. The display rules below (IDEAL
> accepted, fan/mist 1/0 accepted) are replaced by §13. The tests listed here were rewritten.

### Problem

`_mapLegacyDevice` copied the v2 control expressions. It turned any mode except `MANUAL` into
`AUTO`, made fan level 1 out of an absent `fan_level`, and set mist only from `mist == true`.
Legacy firmware actually writes `mode` = `SMART` / `ECO` / `POWER` (`IDEAL` in the older 4 Aug
build) and `state.fan` / `state.mist` as a bool or 0/1. The Control tab then let an owner write
`devices/<id>/controls` with `set({mode: AUTO|MANUAL, fan_level, mist})`. Legacy ESP1 does not
read that protocol, and since §3 the device can look **Online** while this happens.

### Fix

- **Display mapping** (`legacy_telemetry.dart`, legacy branch of `telemetry_reading.dart` only):
  - `legacyModeLabel`: shows the raw string when it is exactly `SMART`, `ECO`, `POWER` or
    `IDEAL`. Anything else is **Unknown**, including `AUTO`/`MANUAL`, other casing, non-strings
    and an absent value. It is never mapped to AUTO/MANUAL.
  - `legacySwitchState`: accepts only `true`/`false` or the integers `1`/`0`. Anything else
    (absent, strings, `2`, `1.5`, ...) is unknown. It is shown as **ON** / **OFF** / **Unknown**.
  - New display-only snapshot fields: `legacyMode`, `legacyFan`, `legacyMist`. For legacy, the v2
    control fields are inert placeholders that are never shown or written: `mode` = the same raw
    label, `fanLevel` = 0 (outside v2's 1..5), `mist` = false. `fan_level` is no longer read for
    legacy.
- **Control entry points.** I checked every one. The only write path in `lib/` is
  `ControlPanelScreen._persistControls` → `DeviceRepository.updateControls`, reached through the
  bottom-bar **Control** tab.
  - **Control tab / `ControlPanelScreen`:** for a legacy device (owner or shared) it builds
    `LegacyUnitState` instead of `ControlPanel`. That view shows "Controls unavailable for this
    firmware: use the unit's buttons", plus Mode / Fan / Mist as read-only text. No
    `ControlPanel`, `Slider` or `Switch` is built, so no write callback exists.
    - The tab itself stays, so the user can see why controls are unavailable.
    - `_syncFromDevice` never copies legacy placeholders into the control state. If the same
      device later turns v2, it re-syncs before the controls render.
    - Defence in depth: `_persistControls` returns without writing if the selected device with
      that id is legacy.
  - **Dashboard:** the legacy dashboard has a read-only "Unit state" section with the same message
    and Mode / Fan / Mist. The v2 dashboard has no controls and is unchanged.
  - **Device card / device list:** no control entry point exists. The long-press sheet has only
    rename / pairing code / remove, so nothing was changed.
  - No other shortcut writes controls (searched `updateControls` and `ControlPanel` across `lib/`).
- **Not touched:** the v2 mapping (`mapTelemetryDevice` non-legacy path), the v2 control path
  (the `ControlPanel` widget, the v2 branch of `ControlPanelScreen`, `updateControls` in
  `DeviceRepository` / `FirestoreDeviceRepository` / mock / unavailable repos), rules, backend
  and firmware.

### Tests (`test/legacy_controls_test.dart`, 10 new)

- Mapping:
  - **Raw mode:** the four known modes stay raw; `AUTO`, `MANUAL`, `smart`, `Eco`, empty,
    padded, numeric, bool and absent all become Unknown.
  - **Fan/mist:** only `true`/`1`/`false`/`0` are accepted; `null`, `'true'`, `'ON'`, `'1'`, `2`,
    `-1`, `1.5`, `0.5` and lists are Unknown.
  - **`fan_level` ignored:** it is not read for legacy.
  - **v2 unchanged:** v2 control mapping still equals the original expressions for the physical
    fixture, with and without mode/fan_level/mist overrides.
- Widgets, each using a repository that records `updateControls` calls:
  - **Owner, Control screen:** no `ControlPanel` / `Slider` / `Switch` / `SwitchListTile`. It
    shows the message plus SMART / ON / OFF, and after tapping every visible label there are
    **0 calls**.
  - **Shared member:** sees the same message.
  - **Unknown values:** shown as Unknown, never AUTO/MANUAL.
  - **Legacy dashboard:** read-only state shown, no controls, 0 calls.
  - **v2 → legacy → v2 on one Control screen:** while legacy there are no controls and 0 calls.
    Back on v2, the slider re-syncs to the new level without an exception. Positive control:
    tapping Manual Mode on v2 records exactly one call, so the harness does detect writes.
  - **`HomeShell`:** with a legacy device, the Devices / Dashboard / Control / History tabs have
    no control widgets, the Control tab shows the message, and there are 0 calls.
- Gate sanity check: with the `ControlPanelScreen` legacy gate temporarily disabled, 5 of the 10
  tests failed. The file was then restored (CRLF, content identical).

| Command | Result |
| --- | --- |
| `flutter analyze --no-pub` | `No issues found! (ran in 19.1s)` |
| `flutter test --no-pub` | `+59: All tests passed!` (baseline 49 → 59; 10 new, 0 existing changed) |

### Still open

- Live check against `TEST-001`: confirm `/state.mode`, `fan` and `mist` actually show up as
  above. The values are source-derived; no production payload has been read.
- `devices/<id>/controls` may already hold old writes from before this fix. Legacy ESP1 ignores
  them, and they were not read or cleaned (no production access by rule).

## 13. Legacy mode controls per the flashed-firmware contract (2 Dec 2026)

Authority: `docs/development/PURA_AIR_RTDB_CONTRACT.md`, derived from the source of the
owner-confirmed flashed build, not observed on the device. No run against production. The v2
mapping, the v2 `ControlPanel`, `updateControls`, rules, backend and firmware are unchanged.

### Display (legacy only)
- **Mode** is the raw `state.mode` when it is exactly `ECO`, `POWER` or `SMART`. Anything else is
  **Unknown**, including `IDEAL` (older build only), `AUTO`/`MANUAL`, other casing and
  non-strings.
- **Fan and mist** are ON/OFF only from JSON booleans `state.fan` / `state.mist`. 1/0, strings and
  absent values are **Unknown**. They are labelled **"Fan (as last commanded)"** and **"Mist (as
  last commanded)"**, because they are ESP1's belief (contract §1), not an electrical
  confirmation.
- **No fan level and no mist toggle** for legacy devices: there is no cloud command for them
  (contract §2). The v2 control fields stay inert placeholders (`fanLevel` 0, `mist` false) that
  are never shown or written.
- The Control tab and the dashboard show this read-only "Unit state". The dashboard adds "Change
  the mode on the Control tab or with the unit's buttons."

### Control (owners only)
- **Buttons.** ECO / POWER / SMART, each with a one-line explanation from contract §3:
  - ECO: "Fan ON, mist OFF."
  - POWER: "Fan ON, mist ON."
  - SMART: "Fan and mist follow the cloud forecast; without one they keep their last state."
- **Current mode.** The button for the currently reported mode is disabled. With Unknown, all
  three are enabled.
- **Write.** `DeviceRepository.setLegacyMode` → `writeLegacyMode`
  (`lib/repositories/legacy_mode_writer.dart`):
  - Writes `update()` at `devices/<id>/controls` with exactly
    `{mode, source: "app", updated_at: ServerValue.timestamp}`.
  - The write seam `RtdbUpdater` exposes only `update`, so the legacy path cannot `set()` the node.
  - `legacyModeCommand` throws for any mode other than ECO/POWER/SMART before any I/O. The device
    id must match the backend `identifier()` pattern.
- **Owner gate.** `FirestoreDeviceRepository.setLegacyMode` applies the same owner gate as
  `updateControls`: signed in, not anonymous, membership role `owner`. Shared members see the state
  and "Shared access is read-only. Only the owner can change the mode." The production rules
  (contract §6) would accept any signed-in user; this gate is app policy.
- **POWER** (mist ON) needs a confirmation dialog ("Switch to POWER?"). Cancel sends nothing.
- **Pending state.**
  - After a tap, the screen shows "Sending… (MODE)" and the buttons are disabled until `state.mode`
    equals the requested mode. Then it shows "Confirmed: device reports MODE".
  - After 15 s unconfirmed, it shows "Not confirmed by device yet (requested MODE)" and the buttons
    re-enable. There is **no automatic retry**. A later device confirmation still resolves it.
- **Errors.** Write errors clear the pending state and are shown plainly. For example,
  `permission-denied` becomes "Mode not sent: permission denied by the database rules", and the
  owner gate becomes "only the device owner can change the mode".

### Warm-up zeros (contract §4.3)
`LegacyFreshnessTracker` now records resets. All times are on the client clock.

- **What counts as a reset.** A drop of `sensors.counter` or `state.last_updated` is a reset at its
  receipt time. If the app attaches shortly after boot, the first-seen value also counts as a
  reset, back-dated:
  - counter ≤ 8 (≤ 40 s of 5 s uploads): reset at receipt − (counter − 1) × 5 s;
  - uptime < 40 s: reset at receipt − uptime.
- **PM.** PM1/PM2.5/PM10 exactly 0 within **40 s** of the last reset is shown as **"Warming up"**
  (value null). A non-zero PM in that window is a reading, and after 40 s a zero is a reading.
- **SCD fields.** `co2` / `temperature` / `humidity` of exactly 0.0 are shown as "Warming up"
  until that field's first non-zero value after the reset, from `/state` or `/sensors`.
- **No reset seen.** Without an observed reset, zeros are shown as values, as before.

### Forecast
The section is unchanged (§5 gating). Forecast `fan`/`mist` are still never read or displayed.

### Tests (`test/legacy_controls_test.dart`, rewritten: 22 tests)
- **Display mapping:** raw modes, with IDEAL/AUTO/MANUAL/casing as Unknown; bool-only fan/mist;
  `fan_level` ignored; v2 control mapping still equals the original expressions.
- **Write path:**
  - The payload is exactly `{mode, source: "app", updated_at: {".sv": "timestamp"}}`.
  - The fake `RtdbUpdater` records one `update` at `devices/TEST-001/controls` with exactly those
    3 keys.
  - Invalid modes (AUTO, MANUAL, IDEAL, eco, "ECO ", "", OFF) and invalid ids produce **no write**.
  - Source guard: `legacy_mode_writer.dart` and the body of `setLegacyMode` contain no `.set(`.
- **Warm-up:** tracker reset/PM window/SCD first-non-zero; attach-after-boot back-dating; mapping
  (zeros → warm-up, non-zero PM kept, PM zero after 41 s is a value, no reset → values); the
  dashboard shows "Warming up".
- **Control tab** (fake repository recording `setLegacyMode` and `updateControls`):
  - Owner: three buttons and explanations, no v2 widgets, current mode disabled.
  - A tap writes one mode and never calls `updateControls`.
  - Pending → confirmed (still Sending while the device reports SMART).
  - Pending → "Not confirmed" at exactly 15 s (still Sending at 14 s), no retry after 2 more
    minutes, late confirmation resolves it.
  - POWER: cancel sends nothing, confirm sends POWER.
  - `permission-denied` is shown plainly.
  - Shared member: no buttons, no writes.
  - Unknown mode/relays.
  - v2 → legacy → v2 on one screen: the v2 slider and `updateControls` still work.
  - `HomeShell`: no v2 controls on any tab.
- **Mutation checks:** a 16 s timeout fails the timeout test; `source: "device"` fails the
  payload test. Both files were restored.
- **Not covered:** `FirestoreDeviceRepository.setLegacyMode` against real Firebase or emulator
  objects (owner gate plus `FirebaseRtdbUpdater`); it is covered only by the source guard and the
  writer tests.

| Command | Result |
| --- | --- |
| `flutter analyze --no-pub` | `No issues found! (ran in 17.5s)` |
| `flutter test --no-pub` | `+71: All tests passed!` (the original 49 unchanged and passing, `+49` when run alone; plus 22 in `legacy_controls_test.dart`, which replaced the 10 from §12) |

### Files (§13)
Modified:
- `lib/models/legacy_telemetry.dart`, `lib/models/device_snapshot.dart` (`legacyWarmingUp`),
  `lib/models/telemetry_reading.dart` (legacy branch only)
- `lib/repositories/device_repository.dart` (CRLF kept), `firestore_device_repository.dart`,
  `mock_device_repository.dart` (CRLF kept, throws `UnsupportedError`),
  `unavailable_device_repository.dart`
- `lib/screens/control_panel_screen.dart` (CRLF kept), `lib/screens/device_dashboard_screen.dart`
- `test/legacy_controls_test.dart`, this file

New: `lib/repositories/legacy_mode_writer.dart`, `lib/widgets/legacy_mode_controls.dart`.

### Still open
- **Live check against `TEST-001`.** Confirm that a mode tap changes `state.mode` (and ESP2) within
  15 s. Not done: no production access by rule.
- **Old children under `controls`.** Earlier app versions wrote `devices/<id>/controls` with
  `set({mode: AUTO|MANUAL, fan_level, mist})`. If those children are still there, it is unverified
  whether the production `controls` validation (contract §6) rejects a merge `update()` next to
  them. Not read or cleaned.
- **Who can write `controls`.** Any signed-in user, including anonymous users with the public API
  key, can write `controls` under the production rules (contract §6). The app's owner gate does not
  change that; the fix is the joint device-identity/rules change.
- **SCD warm-up indicator.** An SCD field that never reports non-zero after a reset stays "Warming
  up" indefinitely, which would hide a dead sensor. The 40 s PM window is from the contract; the
  real PMS warm-up was not measured.

## 14. P3-app: prediction card, local alerts and stuck warm-up check (2 Dec 2026)

Legacy devices only (`telemetry v2` mapping, dashboard and control panel remain unchanged).

- **Prediction parsing (`parseLegacyPrediction` in `lib/models/legacy_telemetry.dart`).**
  Defensively parses `devices/<id>/forecast` (`{fan, mist, aqi_10min, aqi_30min, calculated_at, tpf, alerts, reason, v}`).
  Missing or malformed fields are hidden (`null` / omitted), never zero.
- **90 s freshness.** `isFreshAt(now)` requires `calculated_at` within 90 s of phone time; otherwise
  the dashboard card shows `"Prediction offline (last update Xm ago)"`.
- **Dashboard `"Prediction"` card (`_LegacyPredictionCard` in `lib/screens/device_dashboard_screen.dart`).**
  Always shown on the legacy dashboard. When `mode == SMART` and prediction is fresh, displays
  `"Fan controlled by prediction"`; when `mode == SMART` and prediction is NOT fresh (or missing),
  displays `"SMART mode, prediction offline: fan not being controlled"`; otherwise displays
  `"Prediction advisory only (mode: X)"`. Shows per-parameter status chips (`CLEAR`, `APPROACHING`,
  `EXCEEDED`, `NO_DATA`), `"reaches limit in ~N min"` when `APPROACHING`, `"Above limit"` when
  `EXCEEDED`, the `reason`, and `"Prototype trend estimate"` for `aqi_10min`/`aqi_30min`.
- **Display rounding and Device AQI (`lib/models/legacy_telemetry.dart`, `lib/widgets/aqi_indicator.dart`).**
  Legacy display formatting (`formatLegacyMeasurement`, display-only) rounds CO2 to 0 dp, humidity
  to 0 dp, temperature to 1 dp, and PM1/PM2.5/PM10 to integers. The legacy indicator card displays
  `state.aqi` when it is an integer 0–500, else `"Unavailable"`. **Superseded (FINAL-2):** the card is now
  "Indian AQI (CPCB breakpoints, estimate)", computed from live PM2.5/PM10; `state.aqi` is ignored.
- **Local notifications (`LegacyPredictionAlertTracker` + `NotificationService.showAlert` wired in `HomeShell`).**
  Emits Android local notifications when a parameter newly becomes `APPROACHING` or `EXCEEDED` and for
  `"ventilate"` (`CO2_VENTILATE`), de-duplicated per parameter/state for 15 min and suppressed when prediction is stale.
- **Stuck warm-up check.** Any field still in `"Warming up"` > 2 min after an observed reset transitions to
  `"No reading, check sensor"` (`legacyCheckSensor` on `DeviceSnapshot`), recovering immediately if a non-zero
  reading arrives.
- **Tests (`test/legacy_prediction_test.dart`).** Covers defensive parsing, card text, notification de-duplication,
  `HomeShell` dispatch, and > 2 min stuck warm-up behaviour.
