'use strict';
// Builds the 1-minute Firestore history buckets (history.js) from local event recordings
// (backend/recordings/<id>-YYYY-MM-DD.jsonl, written by prediction-service.js) and writes them to
// devices/<id>/history/<bucket_start_ms>. Deterministic ids: re-running overwrites the same docs.
//
//   node scripts/backfill-history.js --device TEST-001 --dry-run
//   node scripts/backfill-history.js --device TEST-001 --i-approve-history-write
//
// --dry-run never loads Firebase: it prints the bucket count and the first 3 docs only.
// A real run requires --i-approve-history-write and writes only through history.writeHistoryGuarded().
// Never prints credentials or the database URL.
const fs = require('node:fs');
const path = require('node:path');
const { cleanSamples } = require('../ingest-clean');
const decision = require('../decision');
const hist = require('../history');

const RECORDINGS_DIR = path.resolve(__dirname, '..', 'recordings');
const PROFILES_FILE = path.resolve(__dirname, '..', 'config', 'tpf-profiles.json');
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const APPROVE = '--i-approve-history-write';
const CONCURRENCY = 8;
const USAGE = [
  'usage: node scripts/backfill-history.js --device <id> --dry-run [--recordings <dir>]',
  `       node scripts/backfill-history.js --device <id> ${APPROVE} [--recordings <dir>]`,
].join('\n');

function parseArgs(argv) {
  const args = { device: null, dryRun: false, approve: false, recordings: RECORDINGS_DIR };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--device') args.device = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === APPROVE) args.approve = true;
    else if (a === '--recordings') args.recordings = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

// Every recorded event of the device, sorted by receipt time. Corrupt lines are counted, not fatal.
function loadEvents(dir, deviceId) {
  const pattern = new RegExp(`^${deviceId}-\\d{4}-\\d{2}-\\d{2}\\.jsonl$`);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => pattern.test(f)).sort() : [];
  const events = [];
  let skipped = 0;
  for (const f of files) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (typeof e.received_at_ms === 'number') events.push(e); else skipped += 1;
      } catch { skipped += 1; }
    }
  }
  events.sort((a, b) => a.received_at_ms - b.received_at_ms);
  return { files, events, skipped };
}

function buildDocs(dir, deviceId, profilesDoc) {
  const { settle_s: settleS } = decision.resolveDecisionConfig(profilesDoc);
  const { files, events, skipped } = loadEvents(dir, deviceId);
  const { samples } = cleanSamples(events, { settle_s: settleS });
  return { files, events: events.length, skipped, samples: samples.length, docs: hist.buildBuckets(samples) };
}

async function writeDocs(store, deviceId, docs, log) {
  let written = 0;
  let failed = 0;
  for (let i = 0; i < docs.length; i += CONCURRENCY) {
    await Promise.all(docs.slice(i, i + CONCURRENCY).map((doc) => Promise.resolve()
      .then(() => hist.writeHistoryGuarded(store, deviceId, hist.historyDocPath(deviceId, doc.timestamp), doc))
      .then(() => { written += 1; })
      .catch((error) => { failed += 1; log(`history_write_fail bucket=${doc.timestamp} code=${error && error.code ? error.code : 'error'}`); })));
  }
  return { written, failed };
}

// Returns a promise of the exit code. `store` is injectable for offline tests.
async function main(argv = process.argv.slice(2), { store = null, log = (l) => console.log(l), err = (l) => console.error(l) } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (e) { err(`${e.message}\n\n${USAGE}`); return 2; }
  if (!args.device || !DEVICE_ID.test(args.device)) { err(`--device <id> is required\n\n${USAGE}`); return 2; }
  if (args.dryRun === args.approve) { err(`choose exactly one of --dry-run or ${APPROVE}\n\n${USAGE}`); return 2; }
  const profilesDoc = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
  const r = buildDocs(args.recordings, args.device, profilesDoc);
  const first = r.docs.length ? r.docs[0].timestamp : null;
  const last = r.docs.length ? r.docs[r.docs.length - 1].timestamp : null;
  log(`backfill device=${args.device} files=${r.files.length} events=${r.events} skipped_lines=${r.skipped} `
    + `samples=${r.samples} docs=${r.docs.length}`
    + (first === null ? '' : ` first=${new Date(first).toISOString()} last=${new Date(last).toISOString()}`));
  if (args.dryRun) {
    for (const doc of r.docs.slice(0, 3)) log(`${hist.historyDocPath(args.device, doc.timestamp)} ${JSON.stringify(doc)}`);
    log('dry run: nothing written');
    return 0;
  }
  let target = store;
  if (!target) {
    const defaultKey = path.resolve(__dirname, '..', 'serviceAccountKey.json');
    if (!process.env.FIREBASE_SERVICE_ACCOUNT_PATH && !process.env.FIREBASE_SERVICE_ACCOUNT_JSON && fs.existsSync(defaultKey)) {
      process.env.FIREBASE_SERVICE_ACCOUNT_PATH = defaultKey; // this process only
    }
    try {
      const { initFirebase } = require('../firebase');
      target = hist.firestoreHistoryStore(initFirebase().firestore);
    } catch (e) {
      err(`firebase init failed (${e && e.name ? e.name : 'error'}); check credentials`);
      return 1;
    }
  }
  const { written, failed } = await writeDocs(target, args.device, r.docs, log);
  log(`backfill done written=${written} failed=${failed}`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; process.exit(code); }, (e) => { console.error(e.message); process.exit(1); });
}

module.exports = { APPROVE, parseArgs, loadEvents, buildDocs, writeDocs, main };
