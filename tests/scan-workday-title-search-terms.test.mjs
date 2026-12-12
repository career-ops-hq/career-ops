// tests/scan-workday-title-search-terms.test.mjs — the Workday searchText terms
// derived from title_filter.positive follow the entry's effective title gate:
// an entry override replaces the global positives, and a company whose
// filter_on leaves out the title gets no derived terms.
//
// Run: node --test tests/scan-workday-title-search-terms.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CXS = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/acmecareers';
const PAGE = { total: 1, jobPostings: [{ title: 'Platform Engineer', externalPath: '/job/USA---Austin-TX/Platform-Engineer_R1', locationsText: 'Austin, TX', postedOn: 'Posted Today' }] };

const PRELOAD = [
  "import { appendFileSync } from 'node:fs';",
  'globalThis.fetch = async (input, init = {}) => {',
  '  const url = String(input?.url ?? input);',
  '  if (url === `${process.env.FAKE_WD_CXS}/jobs`) {',
  "    appendFileSync(process.env.FAKE_WD_LOG, `${JSON.parse(init.body).searchText}\\n`);",
  "    return new Response(process.env.FAKE_WD_PAGE, { status: 200, headers: { 'content-type': 'application/json' } });",
  '  }',
  "  return new Response('not found', { status: 404 });",
  '};',
].join('\n');

function searchTexts(portalsYml) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-wd-terms-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, portalsYml);
    const preload = join(dir, 'fake-workday.mjs');
    writeFileSync(preload, PRELOAD);
    const log = join(dir, 'requests.log');
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_')) delete env[name];
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), '--dry-run'], {
      cwd: dir, encoding: 'utf-8', timeout: 60_000,
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, FAKE_WD_LOG: log, FAKE_WD_CXS: CXS, FAKE_WD_PAGE: JSON.stringify(PAGE) },
    });
    const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    const seen = existsSync(log) ? readFileSync(log, 'utf-8').split('\n').slice(0, -1) : [];
    return { seen: [...new Set(seen)], out };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const company = (extra = '') => `tracked_companies:
  - name: Acme
    careers_url: https://acme.wd5.myworkdayjobs.com/acmecareers
${extra}`;

test('an entry title_filter override supplies the searched terms', () => {
  const { seen, out } = searchTexts(`title_filter:\n  positive: ["Engineer"]\n${company('    title_filter:\n      positive: ["Analyst"]\n')}`);
  assert.deepEqual(seen, ['Analyst'], out);
});

test('an entry with no positive override keeps the global terms', () => {
  const { seen, out } = searchTexts(`title_filter:\n  positive: ["Engineer"]\n${company('    title_filter:\n      negative: ["Intern"]\n')}`);
  assert.deepEqual(seen, ['Engineer'], out);
});

test('filter_on without title derives no search terms', () => {
  const { seen, out } = searchTexts(`title_filter:\n  positive: ["Engineer"]\nfield_filters:\n  location:\n    positive: ["Austin"]\n${company('    filter_on: [location]\n')}`);
  assert.deepEqual(seen, [''], out);
});
