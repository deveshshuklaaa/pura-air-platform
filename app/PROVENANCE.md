# Provenance: the new app (app/)

## Source

| | |
|---|---|
| Repository | https://github.com/dhruvsharma06-web/pura-air (folder `app/`) |
| Commit | `c4e90d777094ee384f9ec2059764a61a9ae1941a108e5f8d3da08738f44c8b35` (short `c4e90d7`; the repository uses SHA-256 object ids) |
| Author | Dhruv Sharma (team member), commit dated 2026-12-03 02:56 +05:30 |
| Copied on | 2026-12-04, read-only clone outside this repository; nothing was committed or pushed to the source |

The UI, design system, screens, demo and API backends and their tests are Dhruv Sharma's work. This repository
adds a live data path for the flashed unit (`BACKEND=rtdb`) and the changes listed below. The root Flutter app
is unchanged and stays available as the fallback.

## Toolchain

The source app needs Flutter 3.47 / Dart 3.13 (Riverpod 3, Firebase core 5, google_sign_in 7,
firebase_messaging 17). The root app stays on Flutter 3.38.9 at `C:\flutter`. The new app is built with a
side-by-side SDK (Flutter 3.47.1, Dart 3.13.1) at `C:\flutter-app`:

```powershell
cd app
C:\flutter-app\bin\flutter pub get
C:\flutter-app\bin\flutter analyze
C:\flutter-app\bin\flutter test
C:\flutter-app\bin\flutter build apk --debug --dart-define=BACKEND=rtdb
```

If Gradle stops with "Unable to establish loopback connection", Java cannot create its local socket in
the temp folder; point it elsewhere for the build, e.g.
`$env:JAVA_TOOL_OPTIONS='-Djdk.net.unixdomain.tmpdir=C:\dev\PuraAir\app\build\uds'` (the folder must exist).

`BACKEND` defaults to `demo` (the source's default, kept so the demo and API modes behave as before); our
builds pass `--dart-define=BACKEND=rtdb`. The root `analysis_options.yaml` excludes `app/**`, because the root
SDK cannot analyse this package.

## Android identity

| | Source | Here |
|---|---|---|
| namespace / applicationId | `com.puraair.pura_air` | `com.puraair.app` (same as the root app) |
| Firebase config | `--dart-define` values, no google-services.json | the root app's existing `google-services.json`, google-services Gradle plugin |

The same applicationId means this app installs over the root app on a phone (same Firebase Android
registration, no new keys or secrets). Firebase sign-in in `rtdb` mode uses the default options from
`google-services.json`; Google sign-in falls back to its `default_web_client_id`.

## Files from the source (83 files)

SHA-256 is of the source file content at the commit (66 unchanged, 16 modified, 1 moved).
A file marked unchanged hashes the same here.

| Path in app/ | Status | Source SHA-256 | Change |
|---|---|---|---|
| `.gitignore` | unchanged | `441eaa1de5b3db9fae056e7503567e9f8dd94173e1389c60f76956abf729015a` |  |
| `.metadata` | unchanged | `281d02520559e451b70c5db67ac72901a63537ba78f2f5b2c9f2e7e8f4756af8` |  |
| `README.md` | unchanged | `b490c50d12452295a3fd87ac794298c72b2bce674854a5bba213014342809d42` |  |
| `analysis_options.yaml` | unchanged | `d6702eea40def1dc7143adfcf5a3fdf59b8f83ac2ca298857c502775830813a7` |  |
| `android/.gitignore` | unchanged | `b027c9de1011765c015e5819bf857c0d75bfcd0886fb01721c091159012e50f1` |  |
| `android/app/build.gradle.kts` | modified | `9335ceb41afe9e6abf426680eb5500ed2059c3f49dd5e640718b49297007b0fd` | namespace and applicationId `com.puraair.app` (the root app's, so the existing Firebase Android registration is reused); google-services plugin; core library desugaring and compileSdk 37 (flutter_local_notifications 23 / androidx.core 1.19; targetSdk and minSdk unchanged) |
| `android/app/src/debug/AndroidManifest.xml` | unchanged | `30b0832ed8b92dfbd6ae2abfa939ccf26333d37600056b1572bd4a397a18a74b` |  |
| `android/app/src/main/AndroidManifest.xml` | modified | `a797178ca94f07ddf8fb6508528b26ca4cbd8d4ff5600ca355cb291e2c3b21a2` | POST_NOTIFICATIONS permission (local prediction alerts) |
| `android/app/src/main/kotlin/com/puraair/pura_air/MainActivity.kt` | moved | `ad9323c10c1478cdbb4ae2fc9523430f4b4c969b540c91faef2ec0cff2c40472` | to `android/app/src/main/kotlin/com/puraair/app/MainActivity.kt` (package line changed) |
| `android/app/src/main/res/drawable-v21/launch_background.xml` | unchanged | `7ca6d5cec2169c5a98661a119db23a6f3399c8fef2256ff04f3a642831282478` |  |
| `android/app/src/main/res/drawable/launch_background.xml` | unchanged | `94433756fe10005ddd6fc55cc5c0b1e9f3c10b66a08ceac795ece6713d34e28a` |  |
| `android/app/src/main/res/mipmap-hdpi/ic_launcher.png` | unchanged | `6a7c8f0d703e3682108f9662f813302236240d3f8f638bb391e32bfb96055fef` |  |
| `android/app/src/main/res/mipmap-mdpi/ic_launcher.png` | unchanged | `c7c0c0189145e4e32a401c61c9bdc615754b0264e7afae24e834bb81049eaf81` |  |
| `android/app/src/main/res/mipmap-xhdpi/ic_launcher.png` | unchanged | `e14aa40904929bf313fded22cf7e7ffcbf1d1aac4263b5ef1be8bfce650397aa` |  |
| `android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png` | unchanged | `4d470bf22d5c17d84edc5f82516d1ba8a1c09559cd761cefb792f86d9f52b540` |  |
| `android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png` | unchanged | `3c34e1f298d0c9ea3455d46db6b7759c8211a49e9ec6e44b635fc5c87dfb4180` |  |
| `android/app/src/main/res/values-night/styles.xml` | unchanged | `8c5bad5152f217e837519f9c15211d19f39bd45f5f67faf6dd81cb4b299e518f` |  |
| `android/app/src/main/res/values/styles.xml` | unchanged | `937d7c82f539c72eb94fd3a3773f29b3d3fef1997213c92cb632298cedf4bda9` |  |
| `android/app/src/profile/AndroidManifest.xml` | unchanged | `30b0832ed8b92dfbd6ae2abfa939ccf26333d37600056b1572bd4a397a18a74b` |  |
| `android/build.gradle.kts` | unchanged | `6a26dba2cb8dfba1e74f540b0d17a89d96c1301d3c3bfda14348bed257fddcba` |  |
| `android/gradle.properties` | unchanged | `0f82b18017fba6bb5ce3aa4b2d1a00c9382fc8aae7b1d9326e44b18abd66d80b` |  |
| `android/gradle/wrapper/gradle-wrapper.properties` | unchanged | `b690d26223576fe4e63889fad9a00df81945cb870b9476cc5a563152a1a88a74` |  |
| `android/settings.gradle.kts` | modified | `016759283e88ade6eba92910583feeef88b962839b957aa414296afd2952d122` | declares the google-services Gradle plugin |
| `assets/device/dark.webp` | unchanged | `7459348c431f7620b20b49313b3c7c9d8c43cd2bcc3b9d1bee27f37e88ec2d75` |  |
| `assets/device/led.webp` | unchanged | `1b4afc6959ece94172a824b9f9c2754501b8a757af768cc2c8dc674093e7b504` |  |
| `assets/device/light.webp` | unchanged | `f9313e7ba9a8e2f559f5388dca1e23bf6f107162abefc4e5317d481e9ba044ee` |  |
| `assets/fonts/InstrumentSans.ttf` | unchanged | `b24f1812584816958afcf22e22d08e44318c5e51651e25d2438efdde389b33b1` |  |
| `assets/fonts/OFL.txt` | unchanged | `9e27a72ed30eb49a08678f6a5d6ed98ec7ba5368f541637ee0683ec9134ef966` |  |
| `assets/fonts/PHOSPHOR-LICENSE.txt` | unchanged | `687fbe52d0eb5c2353eca27a4037e889145ee0b584d3b1abf67581c4a4a4e47c` |  |
| `assets/fonts/Phosphor-Bold.ttf` | unchanged | `10a0a1cb4f8156a420f9f84cf34c4e9871e58ed2ddea1f6a8079ad07243a7fb2` |  |
| `assets/fonts/Phosphor-Fill.ttf` | unchanged | `a53f5d2630cab5e3b7536ecb9d69d71519a2190298c22b1f8d770dd37bc2940a` |  |
| `assets/fonts/Phosphor.ttf` | unchanged | `06b91e022b7ee899a63efced879392a74f0bacbda54e4467e9f663220d173a10` |  |
| `lib/data/air_repository.dart` | unchanged | `310e05ff6319b9f7afb2f3a3bacdb902731e5e9ea8d97d3cae2a47bc9c41be96` |  |
| `lib/data/api_repository.dart` | unchanged | `2e46ae6a6deb1d52eade3543c8aeb184f51a292c34264314301625c3a1e52df7` |  |
| `lib/data/auth_service.dart` | unchanged | `76bd604bb7aa1ceb84941960959688a35405bea14b35a4d3ef5de3b6ede34a34` |  |
| `lib/data/demo_repository.dart` | unchanged | `351f76b39384f4c23da55d5d26fda45a11417df37ef7772ee60173c3615bbb01` |  |
| `lib/data/firebase/auth_backend.dart` | unchanged | `c1b0f324b706cb6cbdeaf3676b39708c20001174825634c1733bcaac95489b40` |  |
| `lib/data/firebase/firebase_auth_service.dart` | unchanged | `40c2b70db1bb557f9c242bf8cec8d6c3c8b1bed8ed0c1ea54bb334e08ff9f76d` |  |
| `lib/data/firebase/firebase_bootstrap.dart` | unchanged | `f0b0a4f45a10f4c274cf6adfb0d33b8a6deed496662dab49052873302149383f` |  |
| `lib/data/firebase/firebase_config.dart` | unchanged | `0927bbee4406aac659eb274855edac9e3ced17941d64e1c9703a3ee3f61e38d7` |  |
| `lib/data/firebase/firebase_token_provider.dart` | unchanged | `50bb2d14dac9c87f692e2ff6fec53795548e23745bf17c981c7771cba31b23ed` |  |
| `lib/data/firebase/push_registrar.dart` | unchanged | `dfc8c0c21a99eadf678bdf4be3ac0e5728210fbba046b320ad876262bb1e587c` |  |
| `lib/data/models.dart` | unchanged | `99ae1ba9580250a36c1015039866da9fdaddc47be1d5baff8571dbd0a0f9627a` |  |
| `lib/data/naqi.dart` | unchanged | `6c70feda335610a4b95f05bf58b61ad7dce048c4cc4178ae5c37ea3499786b57` |  |
| `lib/design/air_stage.dart` | unchanged | `e13e529f2bbc865f33e530ef5ce91c8d55b70eda6d52687d17b7e7a56f922ef5` |  |
| `lib/design/glass.dart` | unchanged | `e7caba6d817991229e356e841ac126624b8372268e11f05770cb8d7e9724f40f` |  |
| `lib/design/icons.dart` | unchanged | `844bbf759738dd7d64a2313635299159f4950386bccf1d9a8b1fff7403ad7dde` |  |
| `lib/design/nav_strip.dart` | unchanged | `9f79b25098d9fe8ffb7ace5aba1f644ece1f378c9ca5a308605a216171c7e4f8` |  |
| `lib/design/tokens.dart` | unchanged | `714429aced2cd565ef5d417058488ca198d0d6b00f5c2f198c369bf5e135740d` |  |
| `lib/main.dart` | modified | `53c925dd21a09a37202e5ed0db2fabf3729fccc41999883c18ee13f89e402a19` | BACKEND=rtdb starts Firebase from google-services.json |
| `lib/screens/auth/sign_in_screen.dart` | unchanged | `2a510c6b0776a285b5e7d79b6cb39c5c4760df080fe513f7d5ee5b2efc07d765` |  |
| `lib/screens/control_screen.dart` | modified | `c3aaf228497048915cfb34412bccb6e931a2507f7cfabd6b6ef357de15574384` | rtdb: ECO / POWER / SMART only, owner only, POWER confirm, Sending / Confirmed / Not confirmed line, Manual and switches hidden with the reason, ESP1 stream note |
| `lib/screens/devices/boxes.dart` | modified | `26410248c8cd15fb4219c44edb6b78531c57853f23e73099e8c882ed5b182f22` | rtdb: alerts box explains local prediction alerts; no offline alert or AQI slider |
| `lib/screens/devices/device_sheets.dart` | unchanged | `459bd97f835a06950f39f433cbf68886a9f6f56a24e467c2c2c4e190784e0f4f` |  |
| `lib/screens/devices/room_art.dart` | unchanged | `b7da04aa194ee80f8ddb26191d021d0034582c25dfaad11dcc20bb697eac11cf` |  |
| `lib/screens/devices_screen.dart` | modified | `68e76b579d92fa5ccff7f8855ccb34db2d78fd73b049097937684399dbdd1856` | rtdb: add / manage hidden with the reason |
| `lib/screens/forecast_screen.dart` | modified | `d9d9afe8af271497ebb12faa820b082e94c58cfb159ecf6c3caa5129284810d7` | rtdb: "No prediction yet" / "Prediction offline" box; range text uses the widest horizon with a band |
| `lib/screens/home_screen.dart` | modified | `d2f804d4d4af5648e1460c5ae9addbc710cd869aeccddf8e4c74315941d83634` | rtdb: live status panel, Warming up / No reading, check sensor, mist mark; CPCB category names; cause score only when the model sends one |
| `lib/screens/shell.dart` | modified | `d5e480687e6c7bfdb7fc7274dcbb0b833ae5835df14d4f087fa646804c1c383b` | rtdb: empty state without the add-device action |
| `lib/state/auth_providers.dart` | modified | `0d37ff389e46d735588be3db598010259d51bb2f6492a21a6cc38a70c349abbd` | rtdb uses Firebase sign-in without FCM push; local notification permission |
| `lib/state/providers.dart` | modified | `7a0cf2ab84f2017fa04680790e41a89ebeb1602002bf5537c7a79e8faaa2494f` | BackendMode.rtdb and its repository |
| `lib/widgets/cause_art.dart` | unchanged | `fe138856358969c4549662000884b7830bc0bb5a3b0bf75568cc2302ea14b09e` |  |
| `lib/widgets/common.dart` | modified | `3c5a6524afdbe9d8cb67bdc50189623f44cd6351a84f05cf7b40351ca4a80801` | top pill shows "Checking" until rtdb liveness is proven |
| `lib/widgets/visuals.dart` | modified | `58a745164bb9f74279eeeeb3e3e3172daaa3b0528731779c262836803e1dc210` | MetricBox / MetricValue take the text shown for a missing value |
| `pubspec.lock` | modified | `fb51260d8985227980f0c04b04decf01d7dbb5c75eeb926c4859a2d25ed50fd8` | lock file after the three additions |
| `pubspec.yaml` | modified | `b0170574e898e5c9fc724a8781fae74c3527e461b42b388bbb965ad110fe88b4` | adds firebase_database, cloud_firestore, flutter_local_notifications |
| `test/data/api_repository_test.dart` | unchanged | `096bc23a1298a8aee23d9e8ca1422224d282fe9ec22884fbdca5d690d4943aeb` |  |
| `test/data/demo_repository_test.dart` | unchanged | `3c3c703b3dc84c589b195c9ed21ec615d6db1e3511b8e5ae0d69f3efcdb2c9b5` |  |
| `test/data/firebase_auth_test.dart` | unchanged | `ed5f599f94efd92c6178615523c998ca9b7ae6edcc1bed0ec97691da16a9e69a` |  |
| `test/data/models_test.dart` | unchanged | `c3f15048c9e8dff274796eb171b5b54cc8fa5fb220212d0c1770205c9c6c5090` |  |
| `test/data/naqi_test.dart` | unchanged | `2d8cb4176fed6938f7555e99e57cac2921987dffb9938fb938cc394110d9a497` |  |
| `test/data/providers_test.dart` | unchanged | `351a48732baa19465661e7eea4a344037fd5d0b04d97ba906b8113e2f9a314db` |  |
| `test/data/session_test.dart` | unchanged | `e8bb95ce238413d67daa305103041985a4a2bfa23e02be69ab5bacc10b5a1309` |  |
| `test/screens/auth_test.dart` | unchanged | `5e814e8147b5dde048e3000f41695e68931e66ad6aeb28bc8c3c9cf95451f08e` |  |
| `test/screens/devices_test.dart` | unchanged | `e7963dc4f8277e16df65f1b23748d86d3665cffb1a904c7c45740d31c2b4fad9` |  |
| `test/screens/home_test.dart` | unchanged | `1fa446ad0ce7f6533e2f36e72c1d58d163519617a3f41525b0fb6102c22bc48f` |  |
| `web/favicon.png` | unchanged | `7ab2525f4b86b65d3e4c70358a17e5a1aaf6f437f99cbcc046dad73d59bb9015` |  |
| `web/icons/Icon-192.png` | unchanged | `3dce99077602f70421c1c6b2a240bc9b83d64d86681d45f2154143310c980be3` |  |
| `web/icons/Icon-512.png` | unchanged | `baccb205ae45f0b421be1657259b4943ac40c95094ab877f3bcbe12cd544dcbe` |  |
| `web/icons/Icon-maskable-192.png` | unchanged | `d2c842e22a9f4ec9d996b23373a905c88d9a203b220c5c151885ad621f974b5c` |  |
| `web/icons/Icon-maskable-512.png` | unchanged | `6aee06cdcab6b2aef74b1734c4778f4421d2da100b0ff9e52b21b55240202929` |  |
| `web/index.html` | unchanged | `a0986a1f6541c01342837be6f7230d01e0e4760efb4aaead032623de239119af` |  |
| `web/manifest.json` | unchanged | `f54f29a79781ba34b3e8d548da78252f050bbbaa77c1739a200f2dcd5bfe0e2d` |  |

## Files added here (15)

| Path in app/ | Purpose |
|---|---|
| `android/app/google-services.json` | copy of the root app's android/app/google-services.json (same Firebase project and Android app; already tracked in this repository) |
| `android/app/src/main/kotlin/com/puraair/app/MainActivity.kt` | the source MainActivity moved to the new package; only the package line differs |
| `lib/data/rtdb/alerts.dart` | local alerts with 15-minute de-duplication (port of the root app's tracker) |
| `lib/data/rtdb/cpcb_aqi.dart` | Indian AQI (CPCB) matching backend/cpcb-aqi.js and the shared vectors |
| `lib/data/rtdb/history.dart` | Firestore 1-minute buckets to 1 h / 24 h / 7 d charts |
| `lib/data/rtdb/live.dart` | RTDB mapping: receipt-time liveness, reboot zeros, mist, prediction (port of the root app's legacy telemetry rules) |
| `lib/data/rtdb/rtdb_air_repository.dart` | AirRepository for BACKEND=rtdb |
| `lib/data/rtdb/rtdb_source.dart` | Firebase access behind an interface |
| `lib/state/rtdb_providers.dart` | live info and mode confirmation state |
| `lib/widgets/rtdb_panels.dart` | rtdb status panels |
| `test/rtdb/cpcb_vectors_test.dart` | shared CPCB vectors |
| `test/rtdb/fake_source.dart` | test fake |
| `test/rtdb/live_test.dart` | mapping tests |
| `test/rtdb/repository_test.dart` | repository, controls, history, alerts tests |
| `test/rtdb/screens_test.dart` | screens in rtdb mode |

## What `BACKEND=rtdb` does

- Devices: the signed-in user's `users/{uid}/devices` mirror in Firestore (role from the mirror).
- Live data: RTDB `devices/{id}/state` and `sensors`; liveness from the phone's receipt time of changes to
  `sensors.counter` / `state.last_updated` (2 minutes); reboot zeros shown as "Warming up" (or "No reading,
  check sensor" after 2 minutes); PM marked while the mist runs and for 120 s after; the Indian AQI (CPCB)
  computed from PM2.5 and PM10 with the shared vectors (`state.aqi` is ignored).
- Prediction: RTDB `devices/{id}/forecast` from `backend/prediction-service.js` (`fc`, `cause`, `tpf`,
  `reason`, `alerts`), used only while `calculated_at` is within 90 s, else "Prediction offline".
- History: Firestore `devices/{id}/history` 1-minute buckets, shown as 1 h / 24 h / 7 d.
- Controls: ECO / POWER / SMART only, owner only, as `update()` of `devices/{id}/controls` with exactly
  `{mode, source: "app", updated_at: server time}`. Manual, fan and mist switches, and add / rename / share /
  remove are hidden with a one-line reason. The flashed ESP1 does not act on the controls stream yet, so the
  app says a phone mode change is not applied until dev1's ESP1 fix.
- Alerts: local notifications from the prediction, de-duplicated for 15 minutes; no FCM push.

## Licence notes

- The source repository has no LICENSE file of its own. It is used here as a team member's contribution to
  this project; confirm terms with the author before any reuse outside it. Credit: `docs/CREDITS.md`.
- Bundled fonts keep their own licences: `assets/fonts/OFL.txt` (Instrument Sans) and
  `assets/fonts/PHOSPHOR-LICENSE.txt` (Phosphor icons).
- The forecast and cause models shown by this app run in `ai-sidecar/`; see `ai-sidecar/PROVENANCE.md` for
  the DALTON (AGPL-3.0, non-commercial research) notes.
