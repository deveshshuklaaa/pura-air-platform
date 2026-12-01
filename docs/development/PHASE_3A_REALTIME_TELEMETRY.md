# Phase 3A — realtime telemetry software path

Work: 31 October–1 November 2026, Asia/Calcutta. Repository: `C:\dev\PuraAir`.
Branch: `feat/pura-air-stabilization`. Base and final HEAD: `6359a2fe7288b0b5a29354f5c4892eb9e62dd4d6`.

## Outcome and scope

**SOFTWARE VERIFIED:** portable sensor/normalization/serialization behavior, stubbed acquisition adapters, authenticated backend processing, local Firebase persistence/authorized realtime notifications, Flutter state mapping and automatic widget updates. The default-disabled firmware compiles. **PHYSICAL HARDWARE VERIFIED: NONE.** The user explicitly confirmed that no new hardware identification or electrical verification has happened since Phase 2C and authorized the existing simulator/host-test path for this phase.

The software work below is complete within that scope. The full real-sensor acceptance test remains pending; no live ESP1 → deployed backend → deployed Firebase → physical Android test is claimed. Simulator/host fixtures do not become hardware evidence because a payload exercises `source: hardware`.

No GPIO, sensor, ESP32 radio, ADC, actuator or ESP2 interface was enabled. No local configuration, service-account key, Wi-Fi secret or device key was created. No deployed Firebase data/rules, project provisioning, firewall setting, source dependency, telemetry contract, AI model or actuator implementation was changed. No commit, push, merge, reset, rebase or deployment was performed.

## Inspection before changes: implemented versus missing

Reviewed the actual firmware, backend ingestion/durable service, Firebase configuration/rules, Flutter live/history code, telemetry contract and Phase 0/2D reports before implementation. Entry was the reviewed checkpoint above with only unrelated `output/` untracked; no existing intended project changes were overwritten. A SHA-256 manifest of all **139 tracked files** was captured in ignored `build/phase3a/entry-manifest.json`; no presentation file contents were opened.

| Area | Existing implementation | Phase 3A gap / change |
| --- | --- | --- |
| PMS | Real IDF UART2 adapter, 9600 8N1, 32-byte framed/checksummed decoder; separate PMS5003/PMS7003 decoder behavior | Adapter fixed its selection to PMS7003 despite unconfirmed label. Added explicit model selection, default **0/unidentified**, with enabled-I/O compile rejection until 5003 or 7003 is deliberately selected. No alternate GPIO chosen. |
| SCD40/MQ | Real bounded Wire command/CRC driver; optional ADC1 raw sampling with a 48-hour uptime gate | A failed UART or Wire initialization previously stopped all transports. Initialization/retry is now independent; host doubles compile the actual adapter and verify isolation. |
| Firmware delivery | `Event`, `assemble()`, JSON serializer, valid clock policy, four-record RAM outbox, verified-TLS HTTP and bounded retries | Main loop called synchronous networking alongside acquisition. Moved networking to a separate task with an immutable latest-snapshot handoff and single-owner event/outbox state. |
| Backend/Firebase | Authenticated ingestion, strict v2 validation, durable receipts, idempotent history and live projections already existed | Retained production implementation and rules. Added an authorized realtime listener regression for successive backend-driven changes, including missing/zero MQ. |
| Flutter | Live RTDB listeners, Firestore history stream, missing/stale/error UI and timestamp-based history already existed | Added optional integer MQ raw mapping/display and automatic stream-update coverage. Missing Firebase now produces an unavailable repository instead of automatic mock readings. |

## Firmware acquisition, normalization and delivery

`SensorAcquisition` remains the sole UART/I2C/ADC owner. PMS stays on **UART2**, console on UART0, and unused UART1 remains reserved for an **unimplemented** ESP2 interface. PMS baud, directions, protocol checks, atmospheric PM fields, checksum, invalid-frame handling, 500 ms partial-frame timeout and 10-second PM freshness remain intact. The default decoder used by existing synthetic fixtures preserves its previous PMS5003 behavior; the real adapter uses the explicitly configured enum. Unidentified/unsupported decoder selections never accept a packet, and enabled sensor I/O requires a known model.

PMS and Wire transport setup retry independently every ten seconds. A failed Wire setup no longer deletes a working PMS UART driver; failed PMS setup does not prevent valid SCD data. SCD stop/start/ready/read, CRC, NACK/timeout/absence handling and 15-second freshness remain. A pause in acquisition itself exceeding 500 ms still flushes old buffered UART data before parsing, preventing relabelling old bytes as fresh.

MQ remains raw integer ADC counts only, with no gas/VOC/PPM conversion or calibration claim. No ADC conversion occurs before the existing 48-hour uptime gate. A snapshot records the actual sample uptime, and raw MQ is omitted from a newly assembled event if older than two seconds. The firmware cannot prove that a disconnected/floating analog input is safe or valid; electrical review is still mandatory.

`SensorSnapshot` contains value-only PM, SCD and optional MQ samples. `NetworkWorker::publish()` copies it into a **one-entry, zero-wait overwrite queue**; no mutable decoder, clock, outbox or string is shared between tasks. The worker exclusively owns Wi-Fi recovery, SNTP, boot nonce, the portable `TelemetryPipeline`, the existing serializer/outbox and HTTP transport. Network setup/transmission is absent from the acquisition loop. The worker yields at least one RTOS tick; its stack is provisionally 8192 bytes, with no assumed CPU affinity. Queue/task allocation failure leaves acquisition running and reports network unavailability.

After a **future verified** pin/model opt-in, local acquisition can run without network credentials. The worker separately checks the unchanged `runtimeConfigured()` credentials/destination/TLS policy. **Current defaults remain entirely disabled:** sensor/MQ flags false; actual UART/I2C/ADC pins -1; model 0; empty credentials/endpoint. No worker, sensor transport, SNTP or HTTP starts under these defaults. The existing debug console initialization remains; this is not a claim that every MCU pin is electrically inert.

`TelemetryPipeline` checks warm-up, required PM, clock and optional freshness, then creates the existing normalized `Event` before serialization. It preserves the per-boot sequence/nonce semantics and advances sequence only after enqueue. Pending JSON/identity/timestamp bytes remain unchanged through retries. FIFO capacity stays **four**; offline/full behavior is bounded and tested. UTC still requires SNTP; there is no invented epoch or uptime-as-Unix fallback. Authentication failures retain the existing send latch.

The task/queue API was checked against installed pinned headers and [Espressif's ESP-IDF 4.4.7 FreeRTOS reference](https://docs.espressif.com/projects/esp-idf/en/v4.4.7/esp32/api-reference/system/freertos.html). Compilation/source ownership and host tests do not establish real scheduler latency, watchdog behavior, heap/stack headroom or radio/TLS reliability.

## Unchanged wire contract and Firebase structure

```text
Sensor drivers / explicitly synthetic host fixtures
  → SensorSnapshot → normalized Event → existing serializer + bounded outbox
  → POST /ingest/{device_id}, X-Device-Key
  → authentication + strict v2 validation + durable receipt
  → Firestore history + timestamp-fenced RTDB live state
  → authorized Flutter streams → mapping → automatic UI updates
```

Required fields remain `device_id`, stable `event_id`, integer UTC-millisecond `timestamp`, `pm25`, `pm10`. Firmware optionally includes `sequence`, `source: hardware`, PM1, SCD temperature/humidity/CO2 and `mq135_raw` only when valid and available. No schema, accepted ranges, timestamp window, deduplication identity or retry-body policy changed. Missing SCD/MQ stays absent; missing required PM suppresses the event rather than generating zero. See [the unchanged telemetry v2 contract](TELEMETRY_CONTRACT.md).

| Store/path | Purpose retained |
| --- | --- |
| Firestore `telemetry_identities/{identityHash}`, `telemetry_events/{orderedReceipt}`, `telemetry_queue/runtime` | Private durable identity/receipt/worker state. HTTP 202 follows durable acceptance, not completion in both databases. |
| Firestore `devices/{id}/history/{identityHash}` | One history record per producer identity; raw measurements, source, event ID, measurement time and server receipt time retained. Absent optional fields remain absent. |
| RTDB `devices/{id}/state` | Latest timestamp/order-fenced measurements and identity/source/time metadata, including existing optional `mq135_raw`; backend replaces optional measurement fields rather than leaking old values. |
| RTDB `devices/{id}/forecast` | Existing prototype projection retained unchanged; no AI/training/model replacement implemented. |
| Firestore `devices/{id}`, `device_credentials/{id}` and `users/{uid}/devices/{id}` | Private canonical registry/credentials and backend-written display mirrors; no client privilege escalation. |
| RTDB `authorization/{id}` | Existing versioned/expiring owner/shared ACL projection; rules still deny unauthorized writes and protected reads. |

The existing normal Android client configuration selects **`pura-air`**, and it was not changed. No Firebase data connector was exposed by the agent tool inventory in this session; no live project database edition, contents or deployed rules were inspected. Following the user's clarified scope, verification used the **existing local `demo-pura-security` emulator setup**, not a second provisioned project. No real project, endpoint, registry/key provisioning or production migration was created or guessed. A deployed `pura-air` integration test remains a separate gate.

## Flutter realtime flow

The existing `FirestoreDeviceRepository.watchDevices()` watches backend-written membership mirrors and subscribes to RTDB `devices/{id}/state` and `forecast` via `onValue`. `mapTelemetryDevice()` supplies `devicesStreamProvider` / `selectedDeviceProvider`; the dashboard rebuilds on events. A ten-second freshness timer continues to mark readings older than two minutes stale/offline even when streams are silent. Firestore history still uses `snapshots()`, sorts measured timestamps and does not fabricate empty chart samples.

`DeviceSnapshot.mq135Raw` now carries optional integer counts in 0..4095. The dashboard labels them **MQ-135 raw (ADC counts)**. Missing, fractional, string, nonfinite or out-of-range input shows **Unavailable**; an explicitly reported zero shows **0 counts**. No calibrated gas claim is made. Existing PM/temperature/humidity/CO2, measured/received times, device status and simulator labels remain.

An unavailable Firebase application now selects `UnavailableDeviceRepository`: it emits an explicit error and rejects operations rather than silently selecting `MockDeviceRepository`. The mock class remains available to explicit tests; no existing tests were deleted. Normal auth/configuration recovery and any required restart remain operator/application setup concerns; this phase does not create or reconfigure a Firebase app at runtime.

The widget regression keeps the dashboard mounted, sends successive uniquely identified synthetic stream readings, and verifies automatic PM2.5/MQ updates, real zero, later MQ omission and stale status. It does not repump a replacement app or invoke a refresh action between values. A separate real emulator SDK listener test subscribes before authenticated ingestion and verifies three backend-driven notifications and corresponding unique history records. These are complementary software tests, not a claim that native Flutter and the ESP32 were exercised together.

## Exact tests and results

| Command / location | Final actual result |
| --- | --- |
| `npm run check` from `backend/` | Exit 0; all ten configured syntax checks passed. |
| `npm test` from `backend/` | Exit 0; **30 passed, 0 failed/cancelled/skipped**. |
| `npm run test:emulators` from `backend/` | Exit 0; **18 passed, 0 failed/cancelled/skipped**, 33,629.916 ms test duration. Includes all previous 17 and the new authorized realtime notification/MQ omission case. Wrapper completion receipt observed; emulators shut down normally. |
| `flutter test` from root | Exit 0; **26 passed**, all previous 23 plus MQ validation, unavailable Firebase and mounted-dashboard stream-update coverage. Consumed the newly saved emulator fixture before the historical artifact was restored. |
| `flutter analyze` from root | Exit 0; **No issues found**, final analyzer duration **24.2 s**. Earlier implementation analysis also passed (110.2 s). |
| `python firmware/scripts/test_host.py --compiler C:\MinGW\bin\g++.exe` | Exit 0; **22 portable tests**, **15 configuration probes**, **1 default-adapter check + 3 enabled-stub isolation checks** passed. No serial/hardware/network access. All previous tests retained. |
| `firmware\.venv\Scripts\python.exe -m platformio run --project-dir firmware -e esp32_provisional` | Exit 0; final **SUCCESS, 21.04 s** after the worker minimum-yield change. Default-disabled build: RAM **22,032 / 327,680 bytes (6.7%)**, app flash **294,917 / 1,310,720 bytes (22.5%)**. Initial rebuild also passed (106.62 s). |
| `flutter test test/telemetry_test.dart --plain-name 'open dashboard reacts to successive stream events and optional omission'` | Exit 0; **1 passed** after test-lifecycle correction; all assertions retained. |
| `git diff --check` | Exit 0; final tracked diff passed. New authored files also checked for trailing whitespace/extra blank EOF lines. |
| Android device discovery: `adb devices -l` | Successful outside the restricted process sandbox; **no attached Android device**. No physical-phone integration test/APK install or Android emulator run. The existing native test gained MQ assertions but was not executed on a device. |

The provisional size is smaller because the compiler/linker can discard inactive code behind the disabled main-loop gate. It is **not** a size/stack measurement for an enabled hardware configuration and does not establish actual DA flash/antenna/pin compatibility. No enabled ESP32 build, upload, monitor, board reset or radio transmission was attempted.

Firmware build used the existing installed pins with process-local `PLATFORMIO_CORE_DIR=C:\dev\PuraAir\firmware\.platformio`, `PIP_CONSTRAINT=C:\dev\PuraAir\firmware\requirements-lock.txt`, no local header and no inherited build flag overrides. No dependency installation, upgrade or automatic audit fix was performed.

Emulators used the documented process-local Android Studio JBR and `JAVA_TOOL_OPTIONS=-Djdk.net.unixdomain.tmpdir=C:\dev\PuraAir\.java-unix-sockets-disabled` after verifying that path remained absent. Production credential/project/endpoint overrides and phone-execution flags were removed in that process. Only existing demo-project loopback Auth/Firestore/RTDB services were started; negative permission-denied assertions are expected, not rule failures. No new project or public database was created.

### Failed/interrupted development checks

- A restricted-shell compiler capability probe hit the previously known Windows DLL-relocation error, and initial ADB startup could not bind its local server. Installed tools worked with the required local process permissions; no source workaround or machine/firewall change was used. No device was attached.
- The first host suite passed 22 core tests and 15 config probes, then exited 1 compiling new stubs: GCC 6.3 lacks the C++17 inline-variable feature used in the first stub draft. Replaced only stub storage with `extern` declarations/single test definitions. No assertion or production validation was weakened; the complete final host suite passed.
- The first full Flutter run and one traced focused run stalled after the new live-update test body completed. Trace confirmed every assertion, widget removal and controller close completed; asynchronous provider/test teardown did not. Both owned runners were interrupted (exit -1), not counted as passes. The fixture now uses the repository's already established broadcast-stream and explicitly disposed `ProviderContainer` pattern. Focused and full reruns passed; temporary tracing was removed. No production behavior was changed to hide a test failure.
- One patch application was rejected before writing because it attempted to delete/add the same file in one patch. It was reapplied as ordinary updates; this was not a test result or partial product state.

Local logs/evidence remain ignored under `build/phase3a/`, including final firmware/Flutter logs, emulator output, baseline hashes and `telemetry-fixture.this-run.json`. Existing tracked historical JSON artifacts were restored byte-for-byte after the fresh-data validation. The fixed firmware NDJSON fixture was not rewritten (`--emit` was not used).

## Hardware evidence, blockers and next phase

**PHYSICAL HARDWARE VERIFIED: NOT PERFORMED.** No actual sensor value, continuity, supply/logic voltage, current, thermal behavior, ADC range, calibration, ESP1 clock synchronization, Wi-Fi, TLS handshake or real-device ingestion was observed. An empty Android device list is not sensor evidence.

| Remaining gate | Required before a later authorized physical session |
| --- | --- |
| Board identity / PMS GPIO | Read exact shield marking and carrier revision; obtain matching schematic/pinout and trace the reported header with power off. Resolve the WROOM-DA/GPIO25 contradiction; no replacement pin is selected here. |
| PMS variant | Confirm PMS7003 versus PMS5003 label and connector; explicitly select the matching model only afterward. UART remains 9600 8N1; real framing/checksum/freshness still need captured hardware packets. |
| SCD40 | Identify breakout supply/regulator/pull-ups and 3.3 V-compatible signals; **power only one supported breakout supply input at a time**. Verify actual readings/timing and reference comparison, without assuming calibration. |
| MQ-135 | Verify module AO maximum, divider/buffer/protection component values, grounds and supply/heater requirements. **Do not connect unreviewed AO directly to GPIO34**. ADC1/attenuation is not overvoltage protection. Conditioning/calibration remains separate; raw counts are not concentration. |
| Real ESP32 runtime | Review target/flash/antenna setup, task scheduling/watchdog/stack/heap headroom and local acquisition while Wi-Fi/HTTP fails. No hard realtime or lossless-sampling guarantee follows from these tests. |
| Backend / existing real Firebase project | Deliberately select a reviewed reachable authenticated backend, private device provisioning, correct project/rules, clock and verified TLS CA/hostname. No credentials/endpoints are created here. Test durable acceptance/history and access against that approved environment separately. |
| Physical Android app | Reconnect the actual phone and run the existing isolated native integration test; it now asserts raw MQ as well. Then perform the separately approved real-sensor-to-app test. No Android emulator substitutes for the user's phone. |

The latest-sample mailbox may overwrite intermediate snapshots before event creation; the four-record outbox can drop new records on full or exhausted retries and is lost on reboot. A missing/expired clock suppresses telemetry; missing required PM prevents partial SCD-only v2 events. HTTP calls remain bounded and synchronous **inside the separate worker**, and actual scheduling latency is unmeasured. The network worker starts only during setup; an allocation failure is reported and does not automatically retry task creation. Existing dependency/security/retention/production-migration limitations from Phase 2D remain; no dependency security reassessment is claimed here.

Recommended next phase: **hardware identification and an explicitly authorized sensor-only bench validation**, followed by verified Wi-Fi/TLS/authenticated ingestion and an attached physical-phone realtime observation. Collect actual measurement and receipt timestamps/event IDs while the environment changes normally, observe Firebase notifications and automatic app updates, and exercise disconnect/stale recovery. Keep ESP2, actuators, AI/training, prediction replacement and autonomous control out of that phase until separately specified. This task stops at Phase 3A software validation.

## Exact changed files and preservation

Nineteen existing files were extended; nine new files were added (28 intended paths total). All changes remain unstaged:

```text
backend/test/telemetry-emulator.test.js
firmware/README.md
firmware/include/board_config.h
firmware/include/local_config.example.h
firmware/lib/PuraCore/src/pura_core.cpp
firmware/lib/PuraCore/src/pura_core.h
firmware/scripts/test_config.py
firmware/scripts/test_host.py
firmware/src/main.cpp
firmware/src/sensor_acquisition.cpp
firmware/src/sensor_acquisition.h
firmware/test/host_tests.cpp
integration_test/telemetry_e2e_test.dart
lib/main.dart
lib/models/device_snapshot.dart
lib/models/telemetry_reading.dart
lib/screens/device_dashboard_screen.dart
lib/state/device_state.dart
test/telemetry_test.dart
docs/development/PHASE_3A_REALTIME_TELEMETRY.md        (new)
firmware/src/network_worker.cpp                      (new)
firmware/src/network_worker.h                        (new)
firmware/test/adapter_tests.cpp                      (new)
firmware/test/stubs/Arduino.h                        (new)
firmware/test/stubs/Wire.h                           (new)
firmware/test/stubs/driver/uart.h                    (new)
firmware/test/stubs/fake_io.h                        (new)
lib/repositories/unavailable_device_repository.dart  (new)
```

The **120 other tracked entry files remain byte-identical**, including all prior contracts/reports, rules, dependency locks, Firebase project configuration and historical fixtures. No contents under `output/divya-presentation/` were read or modified; its eight pre-existing files remain unrelated/untracked. No local credential header, new private key, generated binary or cache is included as source. Complete tracked/new-file changes were reviewed against the entry manifest and requested scope.

```text
Git branch: feat/pura-air-stabilization
HEAD: 6359a2fe7288b0b5a29354f5c4892eb9e62dd4d6
Working tree: 19 modified tracked files; 9 new intended files; 8 pre-existing unrelated untracked files
Staged: 0
Deleted: 0
Commit created: NO
Push performed: NO
Deployment performed: NO
```

Verbatim final `git status --short --branch` follows.

```text
## feat/pura-air-stabilization...origin/feat/pura-air-stabilization
 M backend/test/telemetry-emulator.test.js
 M firmware/README.md
 M firmware/include/board_config.h
 M firmware/include/local_config.example.h
 M firmware/lib/PuraCore/src/pura_core.cpp
 M firmware/lib/PuraCore/src/pura_core.h
 M firmware/scripts/test_config.py
 M firmware/scripts/test_host.py
 M firmware/src/main.cpp
 M firmware/src/sensor_acquisition.cpp
 M firmware/src/sensor_acquisition.h
 M firmware/test/host_tests.cpp
 M integration_test/telemetry_e2e_test.dart
 M lib/main.dart
 M lib/models/device_snapshot.dart
 M lib/models/telemetry_reading.dart
 M lib/screens/device_dashboard_screen.dart
 M lib/state/device_state.dart
 M test/telemetry_test.dart
?? docs/development/PHASE_3A_REALTIME_TELEMETRY.md
?? firmware/src/network_worker.cpp
?? firmware/src/network_worker.h
?? firmware/test/adapter_tests.cpp
?? firmware/test/stubs/
?? lib/repositories/unavailable_device_repository.dart
?? output/
```
