// tests/scan-workday-keyword-search.test.mjs — a Workday entry with `keywords`
// sends one CXS `searchText` query per keyword and scan.mjs reports the board
// as keyword-scoped (#8477).
//
// Drives the real scan.mjs (--dry-run) against a scratch data root, with
// globalThis.fetch replaced by an --import preload that serves a fake tenant and
// logs each request body.
//
// Run: node --test tests/scan-workday-keyword-search.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CXS = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/acmecareers';

// Values come from the environment, never spliced into this source.
const PRELOAD = [
  "import { appendFileSync } from 'node:fs';",
  'const log = process.env.FAKE_WD_LOG;',
  'const cxs = process.env.FAKE_WD_CXS;',
  'globalThis.fetch = async (input, init = {}) => {',
  '  const url = String(input?.url ?? input);',
  "  const body = init.body ? JSON.parse(init.body) : null;",
  "  appendFileSync(log, `${JSON.stringify({ method: (init.method || 'GET').toUpperCase(), url, searchText: body?.searchText ?? null })}\\n`);",
  "  const json = (payload) => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });",
  "  if (url === `${cxs}/jobs`) return json({ total: 1, jobPostings: [{ title: 'Engineer', externalPath: '/job/USA/Engineer_R1' }] });",
  "  return new Response('not found', { status: 404 });",
  '};',
].join('\n');

function runScan(portalsYml) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-wd-keywords-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, portalsYml);
    const preload = join(dir, 'fake-workday.mjs');
    writeFileSync(preload, PRELOAD);
    const log = join(dir, 'requests.log');
    const env = { ...process.env };
    // Every inherited CAREER_OPS_* setting points at the developer's own data.
    for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_')) delete env[name];
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), '--dry-run'], {
      cwd: dir,
      encoding: 'utf-8',
      timeout: 60_000,
      env: {
        ...env,
        CAREER_OPS_ROOT: dir,
        CAREER_OPS_PORTALS: portals,
        FAKE_WD_LOG: log,
        FAKE_WD_CXS: CXS,
      },
    });
    const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    const requests = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
    const searchTexts = requests.filter((r) => r.method === 'POST' && r.url === `${CXS}/jobs`).map((r) => r.searchText);
    return { out, status: run.status, searchTexts };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const company = `tracked_companies:
  - name: Acme
    careers_url: https://acme.wd5.myworkdayjobs.com/acmecareers
`;

test('keywords become one CXS searchText query each, and the scan reports the scope', () => {
  const { out, status, searchTexts } = runScan(`title_filter:\n  positive:\n    - "Engineer"\n${company}    keywords: ["Engineer", "Data"]\n`);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, ['Engineer', 'Data'], out);
  assert.match(out, /read through keyword queries only/, out);
  assert.match(out, /"Engineer", "Data"/, out);
});

test('workday_search: false keeps the whole-board blind walk', () => {
  const { out, status, searchTexts } = runScan(`title_filter:\n  positive:\n    - "Engineer"\n${company}    workday_search: false\n`);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, [''], out);
  assert.doesNotMatch(out, /read through keyword queries only/, out);
});

test('an entry without keywords searches by the scan title_filter.positive terms', () => {
  const { out, status, searchTexts } = runScan(`title_filter:\n  positive:\n    - "Engineer"\n${company}`);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, ['Engineer'], out);
});
