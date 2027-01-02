// tests/scan-skip-rows-once.test.mjs — a scanner's skip buckets are recorded
// once per posting per status, not once per run.
//
// #2695 made scan.mjs record its title, location and posting-age skips through
// unrecordedOffers, "so the file grows with new postings rather than with
// scans", and modes/scan.md states the contract: "Each posting gets one such
// row per status, not one per scan." scan-interamt.mjs and scan-dayforce.mjs
// were missed. Both refill every skip bucket on every run and appended it
// straight, and both write skipped_dup for each posting already seen. A board
// of 200 stable postings scanned weekly gained about 200 rows a week, and
// stats.mjs counts rows, so "jobs recorded" and the per-portal counts grew
// with the number of runs.
//
// The writer always writes to scan.mjs's own SCAN_HISTORY_PATH, so it comes from
// a copy of the module bound to the fixture root (helpers/scan-instance.mjs).
import { pass, fail, ROOT } from './helpers.mjs';
import { importScanAt } from './helpers/scan-instance.mjs';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { join, relative, sep } from 'path';
import { tmpdir } from 'os';
import { trackedFiles } from '../lib/mjs-files.mjs';

console.log('\nscan-history skip rows — once per posting per status, not once per run');

const root = mkdtempSync(join(tmpdir(), 'career-ops-skip-once-'));
const historyPath = join(root, 'data', 'scan-history.tsv');

/** Rows per `url status` pair. */
function rowCounts() {
  const counts = new Map();
  for (const line of readFileSync(historyPath, 'utf8').split('\n').slice(1)) {
    if (!line.trim()) continue;
    const cols = line.split('\t');
    const key = `${cols[0]} ${cols[5]}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

try {
  const { appendUnrecordedToScanHistory } = await importScanAt(root);
  const record = (urls, status) => appendUnrecordedToScanHistory(
    urls.map((url) => ({ url, source: 'interamt', title: 'Referent', company: 'Stadt', location: 'Berlin' })),
    '2026-10-25',
    status,
  );

  const A = 'https://interamt.de/koop/app/stelle?id=1001';
  const B = 'https://interamt.de/koop/app/stelle?id=1002';
  const C = 'https://interamt.de/koop/app/stelle?id=1003';

  // Run 1, then run 2 with the same bucket: the second run adds nothing.
  const first = await record([A, B], 'skipped_title');
  const second = await record([A, B], 'skipped_title');
  const afterTwo = rowCounts();
  if (first === 2 && second === 0 && afterTwo.get(`${A} skipped_title`) === 1 && afterTwo.get(`${B} skipped_title`) === 1) {
    pass('a skip bucket handed back on the next run writes no second row');
  } else {
    fail(`second run re-recorded the bucket: wrote ${first} then ${second}; rows ${JSON.stringify([...afterTwo])}`);
  }

  // A posting new to the bucket is still recorded, alongside the known one.
  const third = await record([A, C], 'skipped_title');
  const afterThree = rowCounts();
  if (third === 1 && afterThree.get(`${A} skipped_title`) === 1 && afterThree.get(`${C} skipped_title`) === 1) {
    pass('a posting new to the bucket is recorded, the known one is not');
  } else {
    fail(`mixed bucket wrong: wrote ${third}; rows ${JSON.stringify([...afterThree])}`);
  }

  // Each status is its own record: A skipped under another status gets a row.
  const fourth = await record([A, A], 'skipped_dup');
  const afterFour = rowCounts();
  if (fourth === 1 && afterFour.get(`${A} skipped_dup`) === 1 && afterFour.get(`${A} skipped_title`) === 1) {
    pass('another status gets its own row, once, even when the bucket repeats a URL');
  } else {
    fail(`per-status record wrong: wrote ${fourth}; rows ${JSON.stringify([...afterFour])}`);
  }

  if (await record([], 'skipped_title') === 0) {
    pass('an empty bucket writes nothing');
  } else {
    fail('an empty bucket wrote rows');
  }
} catch (err) {
  fail(`appendUnrecordedToScanHistory run crashed: ${err.message}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}

// Census: a scanner that appends a skip status straight re-records the bucket
// every run. Writers allowed to do that, with the reason each records a
// posting once by other means; an entry that stops matching fails below.
const DIRECT_SKIP_WRITERS = new Map([
  ['scan.mjs', 'routes its title/location/age/no-apply buckets through unrecordedOffers itself (#2695); its expired, cooldown and guard rows go to URLs the seen set then skips'],
  ['check-liveness.mjs', 'planExpiredHistoryRows writes each URL once, under the lock'],
]);
const SKIP_APPEND = /appendToScanHistory\([^\n]*['"`](?:skipped_[a-z_]+|cooldown:)/;
// Code lines only: a doc comment naming the call (liveness-core.mjs has one)
// is not a write.
const codeOnly = (src) => src.split('\n').filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line)).join('\n');
const direct = new Set();
for (const abs of trackedFiles(ROOT, (rel) => rel.endsWith('.mjs') && !rel.startsWith('tests/') && rel !== 'test-all.mjs')) {
  const rel = relative(ROOT, abs).split(sep).join('/');
  if (SKIP_APPEND.test(codeOnly(readFileSync(abs, 'utf8')))) direct.add(rel);
}
const unexplained = [...direct].filter((f) => !DIRECT_SKIP_WRITERS.has(f));
const stale = [...DIRECT_SKIP_WRITERS.keys()].filter((f) => !direct.has(f));
if (direct.has('check-liveness.mjs') && unexplained.length === 0 && stale.length === 0) {
  pass('only scan.mjs and check-liveness.mjs append a skip status straight; every other scanner goes through appendUnrecordedToScanHistory');
} else {
  fail(`skip-status writers: unexplained ${JSON.stringify(unexplained)} (use appendUnrecordedToScanHistory), stale allowlist entries ${JSON.stringify(stale)}`);
}

// The two scanners this fixed record every skip bucket through the helper.
for (const file of ['scan-interamt.mjs', 'scan-dayforce.mjs']) {
  const src = codeOnly(readFileSync(join(ROOT, file), 'utf8'));
  const throughHelper = (src.match(/appendUnrecordedToScanHistory\(/g) || []).length;
  if (throughHelper >= 4 && !SKIP_APPEND.test(src)) {
    pass(`${file} records its ${throughHelper} skip buckets through appendUnrecordedToScanHistory`);
  } else {
    fail(`${file} appends a skip bucket straight, or records too few through the helper (${throughHelper})`);
  }
}
