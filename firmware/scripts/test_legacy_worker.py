"""Host-only Phase 3C integration of the supplied, hash-pinned ESP1 boundary.

Copies only allowlisted credential-free acquisition/loop/AQI dependencies into
ignored build output. Applies an additions-only reviewed patch, never changes
the source archive, never imports its config/cloud/Wi-Fi implementation.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import zipfile

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--compiler', default=os.environ.get('CXX', 'g++'))
parser.add_argument('--legacy-archive', type=Path, required=True)
args = parser.parse_args()
compiler = shutil.which(args.compiler)
if not compiler:
    raise SystemExit('Host C++ compiler required')
if (root / 'include/local_config.h').exists():
    raise SystemExit('Refuse integration with a private local_config.h present')
expected_sha = '7a034aa90f7f241f1a72bccb38f143b237d52a6d2c3d66fb42519f01a8f49555'
if hashlib.sha256(args.legacy_archive.read_bytes()).hexdigest() != expected_sha:
    raise SystemExit('Legacy archive differs: inspect before changing the pinned reference')
reference = root / '.pio/phase3c/legacy'
reference.mkdir(parents=True, exist_ok=True)
names = ['sensors.cpp', 'sensors.h', 'esp1_codebase.ino', 'structs.h',
         'structs.cpp', 'aqi.h', 'aqi.cpp', 'uart_manager.h',
         'wifi_manager.h', 'cloud_client.h']
with zipfile.ZipFile(args.legacy_archive) as archive:
    originals = {name: archive.read('esp1_codebase/' + name).decode('utf-8')
                 .replace('\r\r\n', '\n').replace('\r\n', '\n') for name in names}
    # Read in memory only; no secret value is printed or copied to build output.
    config = archive.read('esp1_codebase/config.h').decode('utf-8')
allowed = dict(PMS_RX_PIN='25', PMS_TX_PIN='26', MQ135_PIN='34',
               I2C_SDA_PIN='21', I2C_SCL_PIN='22', ESP2_RX_PIN='16',
               ESP2_TX_PIN='17', UART_BAUDRATE='115200',
               SENSOR_READ_INTERVAL='1000UL', FIREBASE_UPLOAD_INTERVAL='5000UL',
               UART_SEND_INTERVAL='5000UL', HEARTBEAT_INTERVAL='30000UL',
               DEVICE_ID='"TEST-001"', FIRMWARE_VERSION='"2.0.0"')
for name, value in allowed.items():
    if not re.search(r'^#define\s+' + name + r'\s+' + re.escape(value) + r'\s*$', config, re.M):
        raise SystemExit('Legacy definition differs: ' + name)
del config
(reference / 'config.h').write_text('#pragma once\n' + ''.join(
    '#define ' + name + ' ' + value + '\n' for name, value in allowed.items()), encoding='utf-8')

# Small strict unified-patch reader: exactly these three files, additions only,
# every context line checked. No external checkout, shell patching or rewriting.
lines = (root / 'legacy/esp1_phase3c.patch').read_text(encoding='utf-8').splitlines(True)
patched = dict(originals)
index = 0
touched = []
while index < len(lines):
    assert lines[index].startswith('--- a/')
    name = lines[index][6:].strip()
    assert name in ['sensors.cpp', 'sensors.h', 'esp1_codebase.ino'] and name not in touched
    assert lines[index + 1] == '+++ b/' + name + '\n'
    touched.append(name)
    original = originals[name].splitlines(True)
    result, cursor = [], 0
    index += 2
    while index < len(lines) and not lines[index].startswith('--- a/'):
        match = re.fullmatch(r'@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@\n', lines[index])
        assert match, 'Unexpected patch hunk'
        old_count = int(match[2]) if match[2] is not None else 1
        target = int(match[1]) - (1 if old_count else 0)
        assert cursor <= target <= len(original)
        result += original[cursor:target]
        cursor = target
        index += 1
        consumed, produced = 0, 0
        while index < len(lines) and not lines[index].startswith(('@@ ', '--- a/')):
            line = lines[index]
            if line.startswith('+'):
                result.append(line[1:]); produced += 1
            elif line.startswith(' '):
                assert original[cursor] == line[1:], 'Patch context changed'
                result.append(original[cursor]); cursor += 1; consumed += 1; produced += 1
            else:
                raise AssertionError('Only metadata/handoff additions are permitted')
            index += 1
        assert consumed == old_count
        assert produced == (int(match[4]) if match[4] is not None else 1)
    result += original[cursor:]
    patched[name] = ''.join(result)
assert set(touched) == {'sensors.cpp', 'sensors.h', 'esp1_codebase.ino'}
for name, source in patched.items():
    (reference / name).write_text(source, encoding='utf-8')
(reference / 'device_id.h').write_text('#pragma once\n', encoding='utf-8')
(reference / 'WiFi.h').write_text('#pragma once\n// No Wi-Fi stack in host tests.\n', encoding='utf-8')
print('LEGACY_WORKER_REFERENCE archive SHA256=' + expected_sha, flush=True)

core = root / 'lib/PuraCore/src'
sources = [core / 'pura_core.cpp', core / 'acquisition_telemetry.cpp',
           root / 'src/network_worker.cpp', root / 'src/http_transport.cpp',
           reference / 'sensors.cpp', reference / 'structs.cpp', reference / 'aqi.cpp',
           reference / 'esp1_codebase.ino', root / 'test/legacy_worker_tests.cpp']
includes = [root / 'test/legacy_stubs', reference, core, root / 'include', root / 'src']
exe = reference.parent / ('legacy_worker.exe' if os.name == 'nt' else 'legacy_worker')
subprocess.run([compiler, '-x', 'c++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
                '-DPURA_NETWORK_HOST_TEST=1', *['-I' + str(p) for p in includes],
                *map(str, sources), '-o', str(exe)], check=True)
subprocess.run([str(exe)], check=True)
payload = subprocess.check_output([str(exe), '--emit'], text=True)
expected = dict(device_id='TEST-001', event_id='synthetic-boot-1', sequence=1,
                timestamp=1792585849000, source='hardware', pm1=11, pm25=34,
                pm10=45, co2=460.125, temperature=23.5, humidity=48.25, mq135_raw=912)
assert json.loads(payload) == expected, 'Actual legacy-to-worker field mapping changed'
print('LEGACY_WORKER_JSON_PASS count=1', flush=True)
node = shutil.which('node')
if not node:
    raise SystemExit('Node required for offline backend contract validation')
check = "const fs=require('node:fs'); const {validateEvent}=require('./telemetry-contract'); " \
        "const e=JSON.parse(fs.readFileSync(0,'utf8')); " \
        "require('node:assert/strict').deepEqual(validateEvent(e,'TEST-001'),e); " \
        "console.log('LEGACY_WORKER_BACKEND_CONTRACT_PASS count=1');"
subprocess.run([node, '-e', check], input=payload, text=True,
               cwd=root.parent / 'backend', check=True)
