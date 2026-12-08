// tests/scan-workday-keyword-search.test.mjs — Workday searches each effective
// title_filter.positive term, with explicit entry overrides and opt-out (#8477).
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

test('effective title_filter positives become separate Workday queries', () => {
  const { out, status, searchTexts } = runScan(`title_filter:\n  positive:\n    - "Engineer"\n    - "Data"\n${company}`);
  assert.equal(status, 0, out);
  // Lowercased: the provider reuses representativeTitle() (expects a
  // lowercased entry) to also split an AND-group positive and strip each
  // part's stem:/word: prefix. Workday's CXS search is case-insensitive.
  assert.deepEqual(searchTexts, ['engineer', 'data'], out);
  assert.match(out, /read through keyword queries only/, out);
  assert.match(out, /title_filter\.positive/, out);
});

test('a per-entry title_filter replaces the global Workday search terms', () => {
  const { out, status, searchTexts } = runScan(`title_filter:\n  positive:\n    - "Engineer"\n${company}    title_filter:\n      positive: ["Nurse"]\n`);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, ['nurse'], out);
});

test('title-filter search is disabled when filter_on excludes titles', () => {
  const { out, status, searchTexts } = runScan(`title_filter:\n  positive: ["Engineer"]\nfield_filters:\n  location:\n    positive: ["Austin"]\n${company}    filter_on: [location]\n    title_filter:\n      positive: ["Nurse"]\n`);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, [''], out);
});

test('workday_search_terms override title_filter positives', () => {
  const { out, status, searchTexts } = runScan(`title_filter:\n  positive:\n    - "Engineer"\n${company}    workday_search_terms: ["Nurse", "Data"]\n`);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, ['Nurse', 'Data'], out);
  assert.match(out, /workday_search_terms/, out);
});

test('workday_search false restores the whole-board query', () => {
  const { out, status, searchTexts } = runScan(`title_filter:\n  positive:\n    - "Engineer"\n${company}    workday_search: false\n    workday_search_terms: ["Nurse"]\n`);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, [''], out);
  assert.doesNotMatch(out, /read through keyword queries only/, out);
});

test('a Workday entry with no configured terms keeps the whole-board query', () => {
  const { out, status, searchTexts } = runScan(company);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, [''], out);
  assert.doesNotMatch(out, /read through keyword queries only/, out);
});

test('legacy Workday keywords remain supported', () => {
  const { out, status, searchTexts } = runScan(`${company}    keywords: ["Engineer", "Data"]\n`);
  assert.equal(status, 0, out);
  assert.deepEqual(searchTexts, ['Engineer', 'Data'], out);
  assert.match(out, /keywords/, out);
});
