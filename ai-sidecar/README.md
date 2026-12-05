# AI sidecar

Runs the PM2.5 forecast (10 / 30 / 60 min, p10 / p50 / p90) and cooking-cause models for
`backend/prediction-service.js`. The model files and their runtime are vendored unchanged from Dhruv
Sharma's repository (see `PROVENANCE.md`); `sidecar.py` wraps them as a JSON-lines process. The service
starts it through `backend/ai-client.js`; you do not run it by hand.

## Set up (Windows, once)

Python 3.11 is required (`py -0` lists installed versions).

```powershell
py -3.11 -m venv ai-sidecar\.venv
ai-sidecar\.venv\Scripts\python.exe -m pip install -r ai-sidecar\requirements.txt
```

The service looks for `ai-sidecar\.venv\Scripts\python.exe` (Linux/macOS: `ai-sidecar/.venv/bin/python`).
Set `PURA_AI_PYTHON` to use another interpreter. Without a working sidecar the service keeps running on
TPF only and says "model unavailable"; `--no-model` turns it off on purpose.

Loading the models takes about 5-15 s; each forecast takes well under a second.

## Test

```powershell
ai-sidecar\.venv\Scripts\python.exe -m pip install -r ai-sidecar\requirements-test.txt
ai-sidecar\.venv\Scripts\python.exe -m pytest ai-sidecar\tests -q
```

`tests/test_aqi_vectors.py` also checks the shared CPCB AQI vectors used by the backend and the app
against the runtime's `aqi.py`.

## Evidence on our own device

`docs/development/MODEL_EVAL_2DEC.md`: the first check of these models on PMS7003 data (weak evidence).
