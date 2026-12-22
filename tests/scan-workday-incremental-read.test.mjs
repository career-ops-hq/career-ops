// tests/scan-workday-incremental-read.test.mjs — scan.mjs stops a Workday read
// at known postings only on proof: an earlier scan read that board whole, saved
// its results, and judged it under the settings in force now. Rows in
// data/scan-history.tsv are not that proof (they say a posting was seen, not
// that everything below it was), so each case here runs real scans one after
// another in one scratch data root and counts the requests of the last one.
//
// globalThis.fetch is replaced by an --import preload that serves a 10-page fake
// tenant, logs each request, and can fail from a given offset on.
//
// What this does NOT catch: a tenant that does not list newest-first, or that
// backdates a new posting below known ones (found on the board's next full
// read), and real CXS sort behavior.
//
// Run: node --test tests/scan-workday-incremental-read.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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
// crosses midnight), so only the cause under test can force a full read.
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
  "const failFrom = Number(process.env.FAKE_WD_FAIL_FROM || 'Infinity');",
  "const id = (n) => `R${String(n).padStart(7, '0')}`;",
  'globalThis.fetch = async (input, init = {}) => {',
  '  const url = String(input?.url ?? input);',
  "  const body = init.body ? JSON.parse(init.body) : null;",
  "  appendFileSync(log, `${JSON.stringify({ method: (init.method || 'GET').toUpperCase(), url, offset: body?.offset ?? null })}\\n`);",
  "  const json = (payload) => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });",
  '  if (url === `${cxs}/jobs`) {',
  "    if (body.offset >= failFrom) return new Response('no', { status: 403 });",
  '    const rows = [];',
  '    for (let i = body.offset; i < Math.min(body.offset + body.limit, total); i++) {',
  '      const n = total - i;',
  // Every tenth posting is a Manager: rejected by the default title filter.
  "      const role = n % 10 === 0 ? 'Manager' : 'Analyst';",
  "      rows.push({ title: `${role} ${n}`, externalPath: `/job/USA/${role}-${n}_${id(n)}`, locationsText: 'New York, NY' });",
  '    }',
  '    return json({ total, facets: [], jobPostings: rows });',
  '  }',
  "  return new Response('not found', { status: 404 });",
  '};',
].join('\n');

// One scratch data root; scan() runs the real scan.mjs in it.
async function withRoot(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-wd-incremental-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    const portals = join(dir, 'portals.yml');
    const preload = join(dir, 'fake-workday.mjs');
    writeFileSync(preload, PRELOAD);
    const history = join(dir, 'data', 'scan-history.tsv');
    const scan = async ({ total = TOTAL, failFrom = '', titles = ['Analyst'], extraConfig = '', args = [] } = {}) => {
      writeFileSync(portals, `title_filter:\n  positive: ${JSON.stringify(titles)}\n${extraConfig}tracked_companies:\n  - name: Acme\n    careers_url: https://${HOST}/careers\n`);
      const log = join(dir, 'requests.log');
      rmSync(log, { force: true });
      const env = { ...process.env };
      for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_')) delete env[name];
      const run = await new Promise((resolve) => execFile(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), ...args], {
        cwd: dir,
        encoding: 'utf-8',
        timeout: 60_000,
        env: {
          ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, CAREER_OPS_HTTP_CACHE: '0', CAREER_OPS_HOST_PACING: '0',
          FAKE_WD_LOG: log, FAKE_WD_CXS: CXS, FAKE_WD_TOTAL: String(total), FAKE_WD_FAIL_FROM: String(failFrom),
        },
      }, (err, stdout, stderr) => resolve({ status: err ? err.code ?? 1 : 0, stdout, stderr })));
      const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
      assert.equal(run.status, 0, out);
      const requests = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      const offsets = requests.filter((r) => r.method === 'POST' && r.url === `${CXS}/jobs`).map((r) => r.offset);
      return { out, offsets };
    };
    await fn({ scan, history });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const recorded = (history, n) => readFileSync(history, 'utf-8').includes(`_${reqId(n)}\t`);

test('a tenant off its full-read day exists in the first 50 names', () => {
  assert.ok(TENANT);
});

// Each case has its own data root, so they run side by side.
describe('incremental stop', { concurrency: 3 }, () => {
test('after one whole read, an unchanged board costs one request', () => withRoot(async ({ scan }) => {
  assert.equal((await scan()).offsets.length, FULL_READ_REQUESTS);
  const { out, offsets } = await scan();
  assert.deepEqual(offsets, [0], out);
  assert.match(out, /Incremental reads: 1 board\(s\) read down to/, out);
  assert.doesNotMatch(out, /partly read|truncated/i, out);
  assert.equal((await scan({ args: ['--full-read'] })).offsets.length, FULL_READ_REQUESTS);
}));

test('25 new postings: the read stops right after them, all 25 are saved, and the next scan stops at once', () => withRoot(async ({ scan, history }) => {
  await scan({ total: TOTAL - 25 });
  assert.deepEqual((await scan()).offsets, [0, 20, 40]);
  for (let n = TOTAL - 24; n <= TOTAL; n++) assert.ok(recorded(history, n), `posting ${n}`);
  assert.deepEqual((await scan()).offsets, [0]);
}));

test('a first scan cut short after page 0 does not let the next one stop there', () => withRoot(async ({ scan, history }) => {
  const cut = await scan({ failFrom: 20 });
  assert.ok(recorded(history, TOTAL) && !recorded(history, 1), cut.out);
  const { out, offsets } = await scan();
  assert.equal(offsets.length, FULL_READ_REQUESTS, out);
  assert.ok(recorded(history, 1), out);
}));

test('a later scan cut short does not hide the postings it missed', () => withRoot(async ({ scan, history }) => {
  await scan({ total: TOTAL - 40 });
  await scan({ failFrom: 20 }); // reads postings 200-181, misses 180-161
  assert.ok(recorded(history, 181) && !recorded(history, 161));
  assert.deepEqual((await scan()).offsets, [0, 20, 40]);
  assert.ok(recorded(history, 161));
}));

test('a broadened title filter reads the whole board again', () => withRoot(async ({ scan }) => {
  await scan();
  const { out, offsets } = await scan({ titles: ['Analyst', 'Manager'] });
  assert.equal(offsets.length, FULL_READ_REQUESTS, out);
  assert.match(out, /\+ Acme \| Manager 10 \|/, out);
  assert.deepEqual((await scan({ titles: ['Analyst', 'Manager'] })).offsets, [0]);
}));

test('postings that become due under recheck_after_days are read again, wherever they sit', () => withRoot(async ({ scan, history }) => {
  const extraConfig = 'scan_history:\n  recheck_after_days: 30\n';
  const daysAgo = (n) => localToday(new Date(Date.now() - n * 86_400_000));
  const edit = (file, change) => writeFileSync(file, readFileSync(file, 'utf-8').split('\n')
    .map((l) => (l.includes(`_${reqId(5)}`) ? change(l) : l)).join('\n'));
  const pipeline = join(dirname(history), 'pipeline.md');
  await scan({ extraConfig });
  assert.deepEqual((await scan({ extraConfig })).offsets, [0], 'nothing due');
  // Posting 5, on the last page, passes its recheck window. Its open pipeline
  // line still holds it back; processing that line is what makes it due.
  edit(history, (l) => l.replace(/\t\d{4}-\d{2}-\d{2}\t/, `\t${localToday(new Date(Date.now() - 31 * 86_400_000))}\t`));
  assert.deepEqual((await scan({ extraConfig })).offsets, [0], 'still queued');
  edit(pipeline, () => `- [x] https://${HOST}/careers/job/USA/Analyst-5_${reqId(5)}`);
  const { out, offsets } = await scan({ extraConfig });
  assert.equal(offsets.length, FULL_READ_REQUESTS, out);
  assert.match(out, /\+ Acme \| Analyst 5 \|/, out);
  assert.deepEqual((await scan({ extraConfig })).offsets, [0], 'taken up again');
}));

test('a removed scan-history reads the whole board again', () => withRoot(async ({ scan, history }) => {
  await scan();
  rmSync(history);
  assert.equal((await scan()).offsets.length, FULL_READ_REQUESTS);
}));

test('--dry-run proves nothing: it saves no results, so the next scan reads in full', () => withRoot(async ({ scan }) => {
  await scan({ args: ['--dry-run'] });
  assert.equal((await scan()).offsets.length, FULL_READ_REQUESTS);
}));

test('a wider date window than the last whole read reads further down', () => withRoot(async ({ scan }) => {
  await scan({ args: ['--since', '3'] });
  assert.equal((await scan({ args: ['--since', '10'] })).offsets.length, FULL_READ_REQUESTS);
  assert.deepEqual((await scan({ args: ['--since', '3'] })).offsets, [0]);
}));
});
