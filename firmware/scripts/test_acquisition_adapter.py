"""Portable adapter tests; optional byte-identical legacy parser under host stubs.

Never imports archived credentials, starts networking or opens physical interfaces.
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
parser.add_argument('--legacy-archive', type=Path,
                    help='optional authoritative esp1_codebase.zip; read only')
args = parser.parse_args()
compiler = shutil.which(args.compiler)
if not compiler:
    raise SystemExit('Host C++ compiler required')
out = root / '.pio' / 'acquisition-adapter'
out.mkdir(parents=True, exist_ok=True)
core = root / 'lib/PuraCore/src'
sources = [core / 'pura_core.cpp', core / 'acquisition_telemetry.cpp',
           root / 'test/acquisition_telemetry_tests.cpp']
flags = ['-I' + str(core)]
if args.legacy_archive:
    # Only these two credential-free source members are copied into ignored
    # host build output. Never extractall(), archive config.h or Git metadata.
    with zipfile.ZipFile(args.legacy_archive) as archive:
        sensor = archive.read('esp1_codebase/sensors.cpp')
        header = archive.read('esp1_codebase/sensors.h')
        config = archive.read('esp1_codebase/config.h').decode('utf-8')
    pins = {'PMS_RX_PIN': 25, 'PMS_TX_PIN': 26, 'MQ135_PIN': 34,
            'I2C_SDA_PIN': 21, 'I2C_SCL_PIN': 22}
    for name, value in pins.items():
        if not re.search(r'^#define\s+' + name + r'\s+' + str(value) + r'\s*$', config, re.M):
            raise SystemExit('Legacy reference pin definition differs: ' + name)
    if b'HardwareSerial pmsSerial(1)' not in sensor:
        raise SystemExit('Legacy reference PMS UART differs; inspect rather than substitute')
    reference = out / 'reference'
    reference.mkdir(exist_ok=True)
    (reference / 'sensors.cpp').write_bytes(sensor)
    (reference / 'sensors.h').write_bytes(header)
    (reference / 'config.h').write_text('#pragma once\n' + ''.join(
        '#define ' + name + ' ' + str(value) + '\n' for name, value in pins.items()),
        encoding='utf-8')
    flags += ['-DPURA_LEGACY_REFERENCE=1', '-I' + str(reference),
              '-I' + str(root / 'test/legacy_stubs')]
    sources.append(reference / 'sensors.cpp')
    print('LEGACY_REFERENCE sensors.cpp SHA256=' + hashlib.sha256(sensor).hexdigest(), flush=True)
exe = out / ('adapter.exe' if os.name == 'nt' else 'adapter')
subprocess.run([compiler, '-std=c++17', '-Wall', '-Wextra', '-Werror',
                *flags, *map(str, sources), '-o', str(exe)], check=True)
subprocess.run([str(exe)], check=True)
payload = subprocess.check_output([str(exe), '--emit'], text=True)
event = json.loads(payload)
expected = dict(device_id='PA-ADAPTER-FIXTURE', event_id='synthetic-boot-1',
                sequence=1, timestamp=1792585801000, source='hardware',
                pm1=11, pm25=34, pm10=45, co2=460.125,
                temperature=23.5, humidity=48.25, mq135_raw=912)
assert event == expected, 'Exact v2 field mapping or JSON types changed'
for field in ['sequence', 'timestamp', 'pm1', 'pm25', 'pm10', 'co2',
              'temperature', 'humidity', 'mq135_raw']:
    assert type(event[field]) in (int, float), 'Expected JSON number: ' + field
print('ADAPTER_JSON_MAPPING_PASS count=1', flush=True)
# Exercise the actual backend validator, entirely in process: no SDK or services.
node = shutil.which('node')
if not node:
    raise SystemExit('Node is required for the offline backend-contract check')
check = "const fs=require('node:fs'); const {validateEvent}=require('./telemetry-contract'); " \
        "const e=JSON.parse(fs.readFileSync(0,'utf8')); " \
        "require('node:assert/strict').deepEqual(validateEvent(e,e.device_id),e); " \
        "console.log('ADAPTER_BACKEND_CONTRACT_PASS count=1');"
subprocess.run([node, '-e', check], input=payload, text=True,
               cwd=root.parent / 'backend', check=True)
