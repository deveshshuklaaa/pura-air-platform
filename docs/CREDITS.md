# Credits

Pura Air is a team project. This page records who built what, so reused work is credited where it lives.

## Dhruv Sharma (team member)

Source: https://github.com/dhruvsharma06-web/pura-air, pinned at commit
`c4e90d777094ee384f9ec2059764a61a9ae1941a108e5f8d3da08738f44c8b35` (`c4e90d7`, 3 Dec 2026). The repository
was read only; nothing was committed or pushed to it. His code enters this repository as new commits with
provenance files, not as imported git history.

- **App UI, design and architecture** (`app/`): screens, design system, repository architecture, demo and API
  backends, and their tests. Every file is listed with its SHA-256 and status in `app/PROVENANCE.md`.
- **Forecast and cause models, and the AI runtime** (`ai-sidecar/pura_ai/`, `ai-sidecar/models/`): LightGBM
  quantile forecasts with an ONNX network blend, and the cause classifier. Vendored unchanged; see
  `ai-sidecar/PROVENANCE.md`.
- **CPCB AQI function for the firmware, and a device-account security design**: proposed to dev1 for the
  firmware; not part of this repository's flashed build.

## dev1

- Hardware, and the ESP1 / ESP2 firmware (`firmware/`), including the open fixes this project depends on:
  acting on the phone's mode stream, the forecast staleness check, and the device identity change.

## Devesh Shukla

- RTDB data contract, prediction service and decision policy (`backend/`), live integration with the unit,
  Firestore history, the AI sidecar wrapper and client (`ai-sidecar/sidecar.py`, `backend/ai-client.js`),
  the app's live RTDB data path (`app/lib/data/rtdb/`), testing on the real unit, and this integration.

## Licence notes

- The source repository has no LICENSE file. Its code is used here as a team member's contribution to this
  project; confirm terms with the author before any reuse outside it.
- The models were trained on the DALTON indoor air dataset, released under AGPL-3.0 for non-commercial
  research. This is a university research prototype; any commercial use of the models, or of a product that
  ships them, needs a legal review first.
- Bundled fonts keep their own licences (`app/assets/fonts/OFL.txt`, `app/assets/fonts/PHOSPHOR-LICENSE.txt`).
