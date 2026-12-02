"""Host test for the edge TPF engine: unit tests plus replay of the shared vectors.

Compiles lib/PuraCore/src/tpf.cpp with test/tpf_tests.cpp (portable C++17, no Arduino), runs the
self-checking unit tests, then replays firmware/test/fixtures/tpf_vectors.json and compares every
evaluation with the expected output produced by backend/tpf.js. Never opens serial ports.
"""
import argparse
import json
import math
import os
from pathlib import Path
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--compiler', default=os.environ.get('CXX', 'g++'))
args = parser.parse_args()
compiler = shutil.which(args.compiler)
if not compiler:
    raise SystemExit('Host C++ compiler required; set CXX or --compiler')
out = root / '.pio' / 'tpf-tests'
out.mkdir(parents=True, exist_ok=True)
exe = out / ('tpf_tests.exe' if os.name == 'nt' else 'tpf_tests')
subprocess.run([compiler, '-std=c++17', '-Wall', '-Wextra', '-Werror', '-Wconversion', '-Wno-sign-conversion',
                '-I' + str(root / 'lib/PuraCore/src'),
                str(root / 'lib/PuraCore/src/tpf.cpp'), str(root / 'test/tpf_tests.cpp'),
                '-o', str(exe)], check=True)
subprocess.run([str(exe)], check=True)

fixture = json.loads((root / 'test/fixtures/tpf_vectors.json').read_text(encoding='utf-8'))
tol = fixture['tolerance']


def same(a, b):
    if a is None or b is None:
        return a is None and b is None
    if isinstance(a, bool) or isinstance(b, bool):
        return a == b
    return abs(a - b) <= tol * max(1.0, abs(a), abs(b))


# 1. Built-in C++ defaults must equal the JS defaults recorded in the fixture.
printed = subprocess.check_output([str(exe), '--defaults'], text=True).split('\n')
cpp_defaults = {k: float(v) for k, v in (line.split() for line in printed if line.strip())}
if set(cpp_defaults) != set(fixture['defaults']):
    raise SystemExit('Default key sets differ: %s' % sorted(set(cpp_defaults) ^ set(fixture['defaults'])))
for key, value in fixture['defaults'].items():
    if not same(cpp_defaults[key], value):
        raise SystemExit('Default %s differs: C++ %r, JS %r' % (key, cpp_defaults[key], value))

# 2. Replay every vector in arrival order: samples with t <= now are pushed before each evaluation.
lines = []
expected = []
for vector in fixture['vectors']:
    lines.append('V %s %s' % (vector['name'], vector['parameter']))
    for key, value in vector['config'].items():
        lines.append('K %s %r' % (key, value))
    if vector['thresholds'] is not None:
        lines.append('T %r %r' % (vector['thresholds']['warn'], vector['thresholds']['action']))
    samples = vector['samples']
    k = 0
    for evaluation in vector['evaluations']:
        while k < len(samples) and samples[k][0] <= evaluation['now']:
            t, v, flag = samples[k]
            lines.append('S %d %r %d' % (t, v, flag))
            k += 1
        lines.append('E %d' % evaluation['now'])
        expected.append((vector['name'], evaluation))
replay = out / 'tpf_vectors.txt'
replay.write_text('\n'.join(lines) + '\n', encoding='utf-8')
result = subprocess.check_output([str(exe), '--vectors', str(replay)], text=True).splitlines()
if len(result) != len(expected):
    raise SystemExit('Evaluation count differs: C++ %d, expected %d' % (len(result), len(expected)))


def num(text):
    return None if text == 'null' else float(text)


worst = 0.0
for line, (name, evaluation) in zip(result, expected):
    f = line.split()
    got = {
        'parameter': f[3], 'status': f[4], 'current': num(f[5]), 'threshold_warn': num(f[6]),
        'threshold_action': num(f[7]), 'slope_per_min': num(f[8]), 'eta_s': num(f[9]), 'confidence': float(f[10]),
        'experimental': f[11] == '1', 'window_s': float(f[12]), 'samples_used': int(f[13]),
        'computed_at': int(f[14]),
    }
    hyst = {'active': f[15] == '1', 'consecutive': int(f[16]), 'release_since_ms': None if f[17] == 'null' else int(f[17])}
    if f[1] != name:
        raise SystemExit('Vector order differs at %s' % line)
    want = evaluation['output']
    if set(got) != set(want):
        raise SystemExit('Output fields differ: %s' % sorted(set(got) ^ set(want)))
    for key, value in want.items():
        mismatch = got[key] != value if isinstance(value, str) else not same(got[key], value)
        if mismatch:
            raise SystemExit('%s #%s %s: C++ %r, JS %r' % (name, f[2], key, got[key], value))
        if isinstance(value, float) and got[key] is not None and not math.isclose(value, 0.0):
            worst = max(worst, abs(got[key] - value) / max(1.0, abs(value)))
    if hyst != evaluation['hysteresis']:
        raise SystemExit('%s #%s hysteresis: C++ %r, JS %r' % (name, f[2], hyst, evaluation['hysteresis']))

print('TPF shared vectors: %d evaluations in %d vectors match backend/tpf.js (tolerance %g, worst relative diff %.3g)'
      % (len(expected), len(fixture['vectors']), tol, worst), flush=True)
