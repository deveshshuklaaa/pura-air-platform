"""The shared CPCB vectors (backend/test/fixtures/cpcb_aqi_vectors.json, used by the Node and Flutter
tests) must agree with the forecast runtime's aqi.py, the source of the continuous breakpoints."""
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ai-sidecar"))
from pura_ai.aqi import _PM10, _PM25, _sub, naqi  # noqa: E402

VECTORS = json.loads((ROOT / "backend" / "test" / "fixtures" / "cpcb_aqi_vectors.json").read_text(encoding="utf-8"))["cases"]


def _valid(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v >= 0


def test_breakpoints_are_the_ones_we_implement():
    assert _PM25 == [0, 30, 60, 90, 120, 250, 380]
    assert _PM10 == [0, 50, 100, 250, 350, 430, 510]


def test_every_vector_matches_aqi_py():
    checked = 0
    for c in VECTORS:
        pm25, pm10, e = c["pm25"], c["pm10"], c["expected"]
        # Sub-indices: aqi.py _sub, rounded half up (missing or negative is null in our contract).
        for value, edges, key in ((pm25, _PM25, "pm25_index"), (pm10, _PM10, "pm10_index")):
            want = int(math.floor(_sub(value, edges) + 0.5)) if _valid(value) else None
            assert e[key] == want, f"{c['name']} {key}"
        if not _valid(pm25):
            continue  # aqi.py requires PM2.5; PM10-only cases are covered by the sub-index check above
        r = naqi(pm25, pm10 if _valid(pm10) else None)
        assert e["aqi"] == r["value"], c["name"]
        assert e["dominant"] == r["dominant"], c["name"]
        checked += 1
    assert checked >= 40  # 43 of the cases carry PM2.5
