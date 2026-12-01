"""Compile and run the same portable C++ core used by ESP32; never opens serial ports."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--compiler', default=os.environ.get('CXX', 'g++'))
parser.add_argument('--emit', action='store_true', help='emit synthetic sensor-decoder payloads after tests')
parser.add_argument('--legacy-archive', type=Path, help='optional hash-pinned ESP1 archive for Phase 3C integration')
args = parser.parse_args()
compiler = shutil.which(args.compiler)
if not compiler:
    raise SystemExit('Host C++ compiler required; set CXX or --compiler')
out = root / '.pio' / 'host-tests'
out.mkdir(parents=True, exist_ok=True)
exe = out / ('pura_tests.exe' if os.name == 'nt' else 'pura_tests')
subprocess.run([compiler, '-std=c++17', '-Wall', '-Wextra', '-Werror',
                '-I' + str(root / 'lib/PuraCore/src'),
                str(root / 'lib/PuraCore/src/pura_core.cpp'),
                str(root / 'test/host_tests.cpp'), '-o', str(exe)], check=True)
subprocess.run([str(exe)], check=True)
subprocess.run([sys.executable, str(root / 'scripts/test_acquisition_adapter.py'),
                '--compiler', compiler], check=True)
subprocess.run([sys.executable, str(root / 'scripts/test_config.py'), '--compiler', compiler], check=True)
if args.legacy_archive:
    subprocess.run([sys.executable, str(root / 'scripts/test_legacy_worker.py'),
                    '--compiler', compiler, '--legacy-archive', str(args.legacy_archive)], check=True)
else:
    print('Phase 3C legacy integration not run: supply --legacy-archive explicitly', flush=True)
for enabled in (False, True):
    adapter = out / ('adapter_enabled' if enabled else 'adapter_disabled')
    if os.name == 'nt':
        adapter = adapter.with_suffix('.exe')
    # All I/O calls resolve to checked-in stubs, never Arduino or physical ports.
    defines = [] if not enabled else [
        '-DPURA_SENSOR_IO_ENABLED=1', '-DPURA_REPORTED_WROOM_DA=0',
        '-DPURA_PMS_MODEL=7003', '-DPURA_PMS_RX=25', '-DPURA_PMS_TX=26',
        '-DPURA_I2C_SDA=21', '-DPURA_I2C_SCL=22',
        '-DPURA_MQ135_ENABLED=1', '-DPURA_MQ135_ADC=34']
    subprocess.run([compiler, '-std=c++17', '-Wall', '-Wextra', '-Werror',
                    *['-I' + str(root / p) for p in ['test/stubs', 'include', 'src', 'lib/PuraCore/src']],
                    *defines, str(root / 'lib/PuraCore/src/pura_core.cpp'),
                    str(root / 'src/sensor_acquisition.cpp'), str(root / 'test/adapter_tests.cpp'),
                    '-o', str(adapter)], check=True)
    subprocess.run([str(adapter)], check=True)
if args.emit:
    fixture = subprocess.check_output([str(exe), '--emit'], text=True)
    dest = root / 'test/fixtures/telemetry.ndjson'
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(fixture, encoding='utf-8')
    print('Wrote synthetic decoder fixture: ' + str(dest))
