# Provenance: forecast and cause models (ai-sidecar/)

## Source

| | |
|---|---|
| Repository | https://github.com/dhruvsharma06-web/pura-air |
| Commit | `c4e90d777094ee384f9ec2059764a61a9ae1941a108e5f8d3da08738f44c8b35` (short `c4e90d7`; the repository uses SHA-256 object ids) |
| Author | Dhruv Sharma (team member), commit dated 2026-12-03 02:56 +05:30 |
| Copied on | 2026-12-04, read-only clone outside this repository; nothing was committed or pushed to the source |

## What was vendored, unchanged

The files below are byte-for-byte copies of the git objects at that commit (extracted with
`core.autocrlf=false`; `ai-sidecar/.gitattributes` marks them `-text` so git never rewrites their line
endings). SHA-256 is of the file content, so `sha256sum` on a checkout must give the same values.

| Here | Source path | Bytes | SHA-256 |
|---|---|---:|---|
| `pura_ai/__init__.py` | `ai/pura_ai/__init__.py` | 63 | `2973f3950a49ef8d94f147e91d126014624617e3566c629fbe4ea67964d84e90` |
| `pura_ai/aqi.py` | `ai/pura_ai/aqi.py` | 1242 | `d113da8871d4345538744c6e211fe8b427a0be0d4ac42d9a860bfea830ddae62` |
| `pura_ai/features.py` | `ai/pura_ai/features.py` | 5298 | `7f7925b1d527793d8f8dbfc5db1333d396edee45de822068e00c38eebfeb5316` |
| `pura_ai/runtime.py` | `ai/pura_ai/runtime.py` | 12219 | `2ec679daff21d1303c23044c973e26a24e07b9024d6ad9c9b78b5d095674ed15` |
| `models/airnet.onnx` | `ai/models/airnet.onnx` | 9329904 | `75c5cbb8630d9a627e3bdc6c2f9e32e6001d92e7239e7f01a817fd0950a358bd` |
| `models/cause.txt` | `ai/models/cause.txt` | 1574714 | `482df465b1dc5e78fb0535d48a2baf3e353cbf67c455bf1876cb266c8682517a` |
| `models/cause_meta.json` | `ai/models/cause_meta.json` | 1060 | `16201fd8823d2b5928b7f6d66cf9013a98b01bc88427d48b731809053d41d4df` |
| `models/fc_h10_q10.txt` | `ai/models/fc_h10_q10.txt` | 3997471 | `3059edb9aca46b191bc307e582e0e33bc838a557e3221a3a52d3b8dc3d395819` |
| `models/fc_h10_q50.txt` | `ai/models/fc_h10_q50.txt` | 10774177 | `0710bec9efa4714974b2c54e644d4ba32d8bc837c7d528e625a8aa0e8d1e2e6b` |
| `models/fc_h10_q90.txt` | `ai/models/fc_h10_q90.txt` | 2072661 | `4de733aa9785f9bf3be683b270c3453570de848153b6286ad1eb8750279586cc` |
| `models/fc_h30_q10.txt` | `ai/models/fc_h30_q10.txt` | 2697358 | `6a40955948103663649d169a3d464ed63d5ae2e423b1d8817505b30729e5f4f0` |
| `models/fc_h30_q50.txt` | `ai/models/fc_h30_q50.txt` | 7077784 | `90a1591b341476ee0f861b6e259a456a52152e5f80a42576b3f6637fd65ee04a` |
| `models/fc_h30_q90.txt` | `ai/models/fc_h30_q90.txt` | 694996 | `f20d5b46ce3db609408c441536f2e9d754706ab04ad7ccb3ac77328d6d89f7b3` |
| `models/fc_h60_q10.txt` | `ai/models/fc_h60_q10.txt` | 1644062 | `955a40c348eb0190e544923f9668434afc083cb1d5978f79b9bc4825742867bb` |
| `models/fc_h60_q50.txt` | `ai/models/fc_h60_q50.txt` | 3837904 | `c962322420c87770b436e5bf99b38af408dab4ab2fa7c4e4cbccecf4f6a341f5` |
| `models/fc_h60_q90.txt` | `ai/models/fc_h60_q90.txt` | 792294 | `bb4d91f78bc2ee9befab016721dcffd7e79f8dec78eab097b2131dee67f6b746` |
| `models/fc_meta.json` | `ai/models/fc_meta.json` | 1217 | `3d06ed7e4bbba44aa2a94abf2bb6cfe2ed81057f4c3d376781ec8f1719a24394` |

Model versions: forecast `fc-1.0.0`, cause `cz-1.0.0` (from the meta files).

## Not vendored

Training and data code is not needed at runtime and was left out: `ai/pura_ai/{dalton,dataset,finalize,
run_seq,simulate,train_cause,train_forecast,train_seq}.py`, `ai/scripts/`, `ai/reports/`, `ai/tests/`
(it imports the DALTON loader), torch, and the whole `server/` package. The source's model card is
`docs/MODEL_CARD.md` in that repository; its figures are summarised in `docs/FINAL_PROJECT_REPORT.md` here.

## Our code around it (not from the source)

`sidecar.py` (JSON-lines wrapper; the Engine is used through its public `Engine.load` / `infer` only),
`requirements*.txt`, `tests/`, this file, `README.md`, `.gitattributes`. The decision rules, data cleaning
and service integration are in `backend/` (`ai-client.js`, `decision.js`, `prediction-service.js`).
The service does not use the runtime's own `decide()` fan rules; our decision policy stays in charge.

## Licence notes

- The models were trained on DALTON, indoor air data from Indian homes, released under AGPL-3.0 for
  non-commercial research (as stated in the source repository's README, PROJECT.md and model card).
- Use here is a university research prototype. Any commercial use of these models, or of a product that
  ships them, needs a legal review of the DALTON licence first.
- The source repository has no LICENSE file of its own. It is used here as a team member's contribution
  to this project; confirm terms with the author before any reuse outside it. Credit: `docs/CREDITS.md`.
