// tests/scan-workday-incremental-read.test.mjs — scan.mjs reads a Workday board
// only down to the postings data/scan-history.tsv already has, whatever status
// they were recorded under (skipped_title included: that is most of them), and
// reads it in full with --full-read.
//
// Drives the real scan.mjs (--dry-run) against a scratch data root, with
// globalThis.fetch replaced by an --import preload that serves a 10-page fake
// tenant and logs each request.
//
// What this does NOT catch: the full-read rotation day itself (the tenant here
// is chosen so neither today nor tomorrow is its day; the rotation is covered in
// tests/workday-incremental-read.test.mjs), and real CXS sort behavior.
//
// Run: node --test tests/scan-workday-incremental-read.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { boardRotationKey, isFullReadDay } from '../lib/incremental-read.mjs';
import { localToday } from '../lib/local-today.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TOTAL = 200; // 10 pages of 20
// A full read ends on the board's own proof (providers/_paginate.mjs), never on
// the reported total (Workday clamps it), so an exact multiple of the page
// size costs one more request: the empty page past the last posting.
const FULL_READ_REQUESTS = TOTAL / 20 + 1;

// A tenant whose full-read day is neither today nor tomorrow (a run that
// crosses midnight), so the default run is an incremental one.
const today = localToday();
const tomorrow = localToday(new Date(Date.now() + 86_400_000));
const TENANT = Array.from({ length: 50 }, (_, i) => `acme${i}`).find((t) => {
  const key = boardRotationKey({ careers_url: `https://${t}.wd5.myworkdayjobs.com/careers` }, 'workday');
  return !isFullReadDay(key, today, 7) && !isFullReadDay(key, tomorrow, 7);
});
const HOST = `${TENANT}.wd5.myworkdayjobs.com`;
const CXS = `https://${HOST}/wday/cxs/${TENANT}/careers`;
const reqId = (n) => `R${String(n).padStart(7, '0')}`;

const PRELOAD = [
  "import { appendFileSync } from 'node:fs';",
  'const log = process.env.FAKE_WD_LOG;',
  'const cxs = process.env.FAKE_WD_CXS;',
  'const total = Number(process.env.FAKE_WD_TOTAL);',
  "const id = (n) => `R${String(n).padStart(7, '0')}`;",
  'globalThis.fetch = async (input, init = {}) => {',
  '  const url = String(input?.url ?? input);',
  "  const body = init.body ? JSON.parse(init.body) : null;",
  "  appendFileSync(log, `${JSON.stringify({ method: (init.method || 'GET').toUpperCase(), url, offset: body?.offset ?? null })}\\n`);",
  "  const json = (payload) => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });",
  '  if (url === `${cxs}/jobs`) {',
  '    const rows = [];',
  '    for (let i = body.offset; i < Math.min(body.offset + body.limit, total); i++) {',
  '      const n = total - i;',
  "      rows.push({ title: `Analyst ${n}`, externalPath: `/job/USA/Analyst-${n}_${id(n)}`, locationsText: 'New York, NY' });",
  '    }',
  '    return json({ total, facets: [], jobPostings: rows });',
  '  }',
  "  return new Response('not found', { status: 404 });",
  '};',
].join('\n');

function historyTsv(knownCount) {
  const lines = ['url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation'];
  // Recorded under an older title slug: the requisition id is what matches.
  for (let n = 1; n <= knownCount; n++) {
    lines.push(`https://${HOST}/careers/job/USA/Old-${n}_${reqId(n)}\t2026-12-01\tworkday-api\tOld ${n}\tAcme\tskipped_title\tNew York, NY`);
  }
  return `${lines.join('\n')}\n`;
}

function runScan({ knownCount, extraArgs = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-wd-incremental-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    writeFileSync(join(dir, 'data', 'scan-history.tsv'), historyTsv(knownCount));
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, `title_filter:\n  positive:\n    - "Analyst"\ntracked_companies:\n  - name: Acme\n    careers_url: https://${HOST}/careers\n`);
    const preload = join(dir, 'fake-workday.mjs');
    writeFileSync(preload, PRELOAD);
    const log = join(dir, 'requests.log');
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_')) delete env[name];
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), '--dry-run', ...extraArgs], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, FAKE_WD_LOG: log, FAKE_WD_CXS: CXS, FAKE_WD_TOTAL: String(TOTAL) },
    });
    const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    const requests = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const offsets = requests.filter((r) => r.method === 'POST' && r.url === `${CXS}/jobs`).map((r) => r.offset);
    return { out, status: run.status, offsets };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a tenant off its full-read day exists in the first 50 names', () => {
  assert.ok(TENANT);
});

test('an unchanged board is read with one request', () => {
  const { out, status, offsets } = runScan({ knownCount: TOTAL });
  assert.equal(status, 0, out);
  assert.deepEqual(offsets, [0], out);
  assert.match(out, /Incremental reads: 1 board\(s\) read down to postings already in scan-history/, out);
  assert.doesNotMatch(out, /partly read|truncated/i, out);
});

test('25 new postings: the read stops right after them, and all 25 reach the scan', () => {
  const { out, status, offsets } = runScan({ knownCount: TOTAL - 25 });
  assert.equal(status, 0, out);
  assert.deepEqual(offsets, [0, 20, 40], out);
  // (Known rows here are skipped_title, which scan.mjs re-judges against the
  // current title filter, so the pages read also re-offer those: only the new
  // ones are asserted.)
  for (let n = TOTAL - 24; n <= TOTAL; n++) assert.match(out, new RegExp(`\\+ Acme \\| Analyst ${n} \\|`), out);
});

test('--full-read reads every page', () => {
  const { out, status, offsets } = runScan({ knownCount: TOTAL, extraArgs: ['--full-read'] });
  assert.equal(status, 0, out);
  assert.equal(offsets.length, FULL_READ_REQUESTS, out);
});

test('an empty scan-history reads the whole board', () => {
  const { out, status, offsets } = runScan({ knownCount: 0 });
  assert.equal(status, 0, out);
  assert.equal(offsets.length, FULL_READ_REQUESTS, out);
});
