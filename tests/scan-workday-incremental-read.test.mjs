// tests/scan-workday-incremental-read.test.mjs — scan.mjs reads a Workday board
// only down to the postings data/scan-history.tsv already has, and only when an
// earlier scan read the board to its end under the same settings. A capped or
// failed read, a changed filter, a --since run or a history with no such record
// makes the next scan read the whole board.
//
// Drives the real scan.mjs, several scans in a row on one scratch data root,
// with globalThis.fetch replaced by an --import preload that serves a fake
// tenant and logs each request.
//
// What this does NOT catch: the full-read rotation day itself (the tenant here
// is chosen so neither today nor tomorrow is its day; the rotation is covered in
// tests/workday-incremental-read.test.mjs), and real CXS sort behavior.
//
// Run: node --test tests/scan-workday-incremental-read.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { boardRotationKey, isFullReadDay } from '../lib/incremental-read.mjs';
import { localToday } from '../lib/local-today.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TOTAL = 100; // 5 pages of 20
const ALL = [0, 20, 40, 60, 80];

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
  "    if (body.offset >= Number(process.env.FAKE_WD_FAIL_FROM || Infinity)) return new Response('gone', { status: 404 });",
  '    const rows = [];',
  '    for (let i = body.offset; i < Math.min(body.offset + body.limit, total); i++) {',
  '      const n = total - i;',
  "      rows.push({ title: `${n % 2 ? 'Analyst' : 'Planner'} ${n}`, externalPath: `/job/USA/Job-${n}_${id(n)}`, locationsText: 'New York, NY' });",
  '    }',
  '    return json({ total, facets: [], jobPostings: rows });',
  '  }',
  "  return new Response('not found', { status: 404 });",
  '};',
].join('\n');

const ANALYST = 'title_filter:\n  positive:\n    - "Analyst"\n';
const portalsYml = ({ filter = ANALYST, maxPages = null, extra = '' } = {}) => `${filter}tracked_companies:
  - name: Acme
    careers_url: https://${HOST}/careers
${maxPages ? `    max_pages: ${maxPages}\n` : ''}${extra}`;

/** One data root; scan() runs the real scan.mjs on it and returns the page offsets it asked for. */
async function withRoot(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-wd-incremental-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    const portals = join(dir, 'portals.yml');
    const preload = join(dir, 'fake-workday.mjs');
    writeFileSync(preload, PRELOAD);
    const log = join(dir, 'requests.log');
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_')) delete env[name];
    const scan = async ({ total = TOTAL, args = [], failFrom = '', ...settings } = {}) => {
      writeFileSync(portals, portalsYml(settings));
      rmSync(log, { force: true });
      const run = await promisify(execFile)(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), ...args], {
        cwd: dir,
        encoding: 'utf-8',
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, CAREER_OPS_HTTP_CACHE: '0',
          FAKE_WD_LOG: log, FAKE_WD_CXS: CXS, FAKE_WD_TOTAL: String(total), FAKE_WD_FAIL_FROM: String(failFrom),
        },
      }).catch((err) => assert.fail(`scan.mjs failed: ${err.message}\n${err.stdout ?? ''}${err.stderr ?? ''}`));
      const out = `${run.stdout}${run.stderr}`;
      const requests = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      return { out, offsets: requests.filter((r) => r.method === 'POST' && r.url === `${CXS}/jobs`).map((r) => r.offset) };
    };
    const file = (...parts) => {
      const path = join(dir, ...parts);
      return existsSync(path) ? readFileSync(path, 'utf-8') : '';
    };
    await fn({ dir, scan, file });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a tenant off its full-read day exists in the first 50 names', () => {
  assert.ok(TENANT);
});

// Each test has its own data root and mostly waits on scan.mjs, so they overlap.
describe('scan.mjs incremental reads', { concurrency: 4 }, () => {
test('after one full read, an unchanged board costs one request and new postings cost only their pages', () => withRoot(async ({ scan, file }) => {
  assert.deepEqual((await scan()).offsets, ALL, 'the first scan reads the whole board');
  const again = await scan();
  assert.deepEqual(again.offsets, [0], again.out);
  assert.match(again.out, /Incremental reads: 1 board\(s\) read down to postings already in scan-history/, again.out);
  assert.doesNotMatch(again.out, /partly read|truncated/i, again.out);

  // 25 newer postings: page 0 is new, page 1 is mixed, page 2 is all known.
  const grown = await scan({ total: TOTAL + 25 });
  assert.deepEqual(grown.offsets, [0, 20, 40], grown.out);
  const pipeline = file('data', 'pipeline.md');
  for (let n = TOTAL + 1; n <= TOTAL + 25; n += 2) assert.ok(pipeline.includes(`_${reqId(n)}`), `new posting ${n} reached the pipeline`);

  assert.deepEqual((await scan({ total: TOTAL + 25 })).offsets, [0], 'an incremental read keeps the coverage');
  assert.equal((await scan({ total: TOTAL + 25, args: ['--full-read'] })).offsets.length, 7, '--full-read reads every page');
}));

test('a capped read never ends a later one, before or after max_pages is raised', () => withRoot(async ({ scan, file }) => {
  const capped = await scan({ maxPages: 2 });
  assert.deepEqual(capped.offsets, [0, 20], capped.out);
  const again = await scan({ maxPages: 2 });
  assert.deepEqual(again.offsets, [0, 20], again.out);
  assert.match(again.out, /page-cap/, 'the board is still reported as partly read');
  assert.deepEqual((await scan({ maxPages: 10 })).offsets, ALL);
  assert.ok(file('data', 'pipeline.md').includes(`_${reqId(1)}`), 'the oldest posting is reached');
}));

test('a read cut short by a failed page makes the next scan read in full', () => withRoot(async ({ scan }) => {
  assert.deepEqual((await scan()).offsets, ALL);
  // Same settings throughout: 45 new postings, but page 1 fails, so 25 stay
  // unread between the new page 0 and the known ones.
  const cut = await scan({ total: TOTAL + 45, failFrom: 20 });
  assert.equal(cut.offsets.at(-1), 20, cut.out);
  assert.equal((await scan({ total: TOTAL + 45 })).offsets.length, 8);
}));

test('a broadened filter reads the whole board again; adding a company does not', () => withRoot(async ({ scan, file }) => {
  await scan();
  assert.ok(!file('data', 'pipeline.md').includes(`_${reqId(2)}`), 'a Planner is filtered out');
  const added = await scan({ extra: '  - name: Other\n    careers_url: https://jobs.lever.co/other\n' });
  assert.deepEqual(added.offsets, [0], added.out);
  const broad = await scan({ filter: `${ANALYST}    - "Planner"\n` });
  assert.deepEqual(broad.offsets, ALL, broad.out);
  assert.ok(file('data', 'pipeline.md').includes(`_${reqId(2)}`), 'the oldest Planner is now offered');
}));

test('a --since run leaves no coverage: its cut is not in scan-history', () => withRoot(async ({ scan }) => {
  await scan();
  await scan({ total: TOTAL + 5, args: ['--since', '3'] });
  assert.equal((await scan({ total: TOTAL + 5 })).offsets.length, 6);
}));

test('a scan-history with no coverage record (one written before this feature) is not trusted', () => withRoot(async ({ dir, scan }) => {
  await scan();
  rmSync(join(dir, 'data', 'cache', 'board-coverage'), { recursive: true });
  assert.deepEqual((await scan()).offsets, ALL);
}));

test('--dry-run writes no coverage', () => withRoot(async ({ dir, scan }) => {
  assert.deepEqual((await scan({ args: ['--dry-run'] })).offsets, ALL);
  assert.equal(existsSync(join(dir, 'data', 'cache', 'board-coverage')), false);
}));
});
