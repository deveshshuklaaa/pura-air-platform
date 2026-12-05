'use strict';
// Phase 3D-AI sensor recorder (DESIGN ONLY: written, never executed in Phase 3D-AI).
//
// Listens to devices/<id>/sensors in the Realtime Database and appends every value event to a local
// CSV with the laptop's wall-clock receipt time. It stores the snapshot exactly as received
// (JSON-encoded, no renaming, no unit or label fixes), because the flashed firmware's PM channel
// labelling is unresolved (Phase 3D-A finding N2). Labels can be corrected later from the raw column.
//
// Safety:
// - Refuses to start without --i-approve-read-only.
// - Contains no database mutation calls; test/sensor-recorder.test.js greps this file to keep it so.
// - Output must stay under backend/recordings/, which is gitignored.
// - Admin credentials are write-capable in principle. The guarantee here is code-level only.
const fs = require('node:fs');
const path = require('node:path');

const APPROVAL_FLAG = '--i-approve-read-only';
const DEFAULT_DEVICE = 'TEST-001';
const RECORDINGS_DIR = path.resolve(__dirname, '..', 'recordings');
const CSV_HEADER = 'received_at_ms,received_at_iso,device_id,snapshot_kind,raw_json';

const USAGE = [
  `usage: node scripts/sensor-recorder.js ${APPROVAL_FLAG} [--device TEST-001] [--out recordings/<file>.csv]`,
  '',
  'Read-only listener for devices/<device>/sensors. Appends one CSV row per value event.',
  'Credentials and target come from the same env vars as firebase.js',
  '(FIREBASE_SERVICE_ACCOUNT_PATH / FIREBASE_SERVICE_ACCOUNT_JSON, FIREBASE_DATABASE_URL).',
  'snapshot_kind is "initial" for the first event (existing data, not a fresh upload), else "change".',
].join('\n');

function parseArgs(argv) {
  const args = { approved: false, device: DEFAULT_DEVICE, out: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === APPROVAL_FLAG) args.approved = true;
    else if (flag === '--device') args.device = argv[++i];
    else if (flag === '--out') args.out = argv[++i];
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new Error(`unknown argument: ${flag}`);
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(args.device || '')) throw new Error('invalid --device');
  args.out = path.resolve(args.out ? args.out : path.join(RECORDINGS_DIR, `${args.device}-sensors.csv`));
  const relative = path.relative(RECORDINGS_DIR, args.out);
  if (relative.startsWith('..') || path.isAbsolute(relative) || !relative.endsWith('.csv')) {
    throw new Error(`--out must be a .csv file inside ${RECORDINGS_DIR} (gitignored)`);
  }
  return args;
}

function csvField(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// One CSV line. raw is JSON.stringify of the snapshot value, untouched (null when the node is absent).
function formatRow(receivedAtMs, deviceId, kind, rawValue) {
  return [receivedAtMs, new Date(receivedAtMs).toISOString(), deviceId, kind, JSON.stringify(rawValue ?? null)]
    .map(csvField).join(',') + '\n';
}

function appendLine(file, line) {
  if (!fs.existsSync(file)) fs.appendFileSync(file, CSV_HEADER + '\n');
  fs.appendFileSync(file, line);
}

function run(args) {
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  // Loaded only after the approval gate so a refused start never initialises Firebase.
  const { initFirebase } = require('../firebase');
  const { rtdb } = initFirebase();
  const ref = rtdb.ref(`devices/${args.device}/sensors`);
  let first = true, rows = 0;
  const onValue = (snapshot) => {
    const receivedAt = Date.now(); // laptop wall clock at receipt; the device timestamp is millis() since boot
    appendLine(args.out, formatRow(receivedAt, args.device, first ? 'initial' : 'change', snapshot.val()));
    first = false; rows += 1;
  };
  const onError = (error) => { console.error(`listener_error: ${error && error.code ? error.code : error}`); process.exitCode = 1; };
  ref.on('value', onValue, onError);
  console.log(`recording devices/${args.device}/sensors -> ${args.out} (read-only; Ctrl+C to stop)`);
  const stop = () => { ref.off('value', onValue); console.log(`stopped after ${rows} rows`); process.exit(process.exitCode || 0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

function main(argv = process.argv.slice(2)) {
  let args;
  try { args = parseArgs(argv); }
  catch (error) { console.error(`${error.message}\n\n${USAGE}`); return 2; }
  if (args.help) { console.log(USAGE); return 0; }
  if (!args.approved) {
    console.error(`refusing to start: pass ${APPROVAL_FLAG} to confirm this read-only listener may connect.\n\n${USAGE}`);
    return 2;
  }
  run(args);
  return null; // keeps running until a signal arrives
}

if (require.main === module) {
  const code = main();
  if (code !== null) process.exitCode = code;
}

module.exports = { APPROVAL_FLAG, CSV_HEADER, RECORDINGS_DIR, parseArgs, csvField, formatRow };
