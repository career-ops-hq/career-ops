// reconcile-pipeline.mjs --from-tracker (#5124): a posting evaluated outside
// batch mode reaches applications.md and stays in pipeline.md "Pendientes",
// where the next scan re-surfaces it and it is triaged again. The reporter
// counted 57 of 346 pending rows that were already in the tracker.
//
// The tracker row is matched on the canonical posting URL (normalizeUrl), the
// same key merge-tracker.mjs dedupes on. The URL comes from the tracker's URL
// column when it has one, and otherwise from the URL the row's own report
// header names: the default nine-column tracker has no URL cell at all, and its
// `Via` cell is the agency that referred the candidate, never the posting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'reconcile-pipeline.mjs');

const PIPELINE = `# Pipeline

## Pending

- [ ] https://jobs.example.test/101 | Example Company | Senior Engineer | Remote
- [ ] https://jobs.example.test/202 | Other Company | Staff Engineer | Berlin
- [ ] https://jobs.example.test/303 | Third Company | 数据工程师 | Remote

## Processed

`;

// The default nine-column tracker: no URL cell.
const TRACKER_DEFAULT = `# Applications

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|
| 12 | 2026-12-20 | Example Company | Senior Engineer | 4.2/5 | Applied | ✅ | [12](reports/12-example.md) | applied by hand |
| 13 | 2026-12-21 | Third Company | Platform Engineer | 3.8/5 | Applied | ❌ | [13](reports/13-third.md) | title differs |
`;

// A tracker that carries the URL column merge-tracker --migrate-urls adds.
const TRACKER_WITH_URL = `# Applications

| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|---|---|---|---|---|---|---|---|---|
| 12 | 2026-12-20 | Example Company | Senior Engineer | 4.2/5 | Applied | ✅ | [12](reports/12-example.md) | applied by hand | [jobs.example.test](https://jobs.example.test/101) |
`;

// The Via column is the agency, so a tracker with Via and no URL cell names no
// posting at all.
const TRACKER_VIA_ONLY = `# Applications

| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 12 | 2026-12-20 | Example Company | Example Staffing | Senior Engineer | 4.2/5 | Applied | ✅ | - | applied by hand |
`;

const REPORT = `# Evaluation: Example Company — Senior Engineer

**Score:** 4.2/5
**URL:** https://jobs.example.test/101
**PDF:** reports/12-example.pdf
`;

const REPORT_THIRD = `# Evaluation: Third Company — Platform Engineer

**Score:** 3.8/5
**URL:** https://jobs.example.test/303
`;

function fixture(t, tracker = TRACKER_DEFAULT, { reports = { '12-example.md': REPORT } } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-from-tracker-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  const pipeline = join(root, 'data', 'pipeline.md');
  const trackerFile = join(root, 'data', 'applications.md');
  writeFileSync(pipeline, PIPELINE);
  writeFileSync(trackerFile, tracker);
  for (const [name, text] of Object.entries(reports)) writeFileSync(join(root, 'reports', name), text);
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const key of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_PORTALS', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_TRACKER']) delete env[key];
  const run = (...args) => {
    const r = spawnSync(process.execPath,
      [SCRIPT, '--pipeline', pipeline, '--state', join(root, 'data', 'no-batch-state.tsv'), '--tracker', trackerFile, ...args],
      { cwd: root, env, encoding: 'utf-8', timeout: 30_000 });
    assert.equal(r.error, undefined, r.error?.message);
    return r;
  };
  return { root, pipeline, run };
}

test('without --from-tracker a tracked posting stays in Pendientes', (t) => {
  const f = fixture(t);
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(f.pipeline, 'utf-8');
  assert.match(text.split('## Processed')[0], /jobs\.example\.test\/101/,
    'the posting the tracker already holds must still be pending without the flag');
});

test('--from-tracker matches the URL the row report names when the tracker has no URL column', (t) => {
  const f = fixture(t);
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const [pending, processed] = readFileSync(f.pipeline, 'utf-8').split('## Processed');
  assert.doesNotMatch(pending, /jobs\.example\.test\/101/, 'the tracked posting must leave Pendientes');
  assert.match(processed, /\[12\]\((?:\.\.\/)?reports\/12-example\.md\)/, 'the moved row links the tracker report');
  assert.match(processed, /4\.2\/5/, 'the moved row keeps the tracker score');
  assert.match(processed, /PDF ✅/, 'the moved row keeps the tracker PDF flag');
  assert.match(pending, /jobs\.example\.test\/202/, 'the untracked posting is untouched');
});

test('--from-tracker reads the URL column when the tracker has one', (t) => {
  const f = fixture(t, TRACKER_WITH_URL, { reports: {} });
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const [pending, processed] = readFileSync(f.pipeline, 'utf-8').split('## Processed');
  assert.doesNotMatch(pending, /jobs\.example\.test\/101/);
  assert.match(processed, /jobs\.example\.test\/101/);
});

test('a Via agency name is never read as the posting URL', (t) => {
  const f = fixture(t, TRACKER_VIA_ONLY, { reports: {} });
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(f.pipeline, 'utf-8').split('## Processed')[0], /jobs\.example\.test\/101/,
    'no row names a posting, so nothing may be moved on the agency name');
  assert.match(r.stderr, /names a posting URL/);
});

test('--from-tracker lists a role mismatch and leaves the row pending', (t) => {
  const f = fixture(t, TRACKER_DEFAULT, { reports: { '12-example.md': REPORT, '13-third.md': REPORT_THIRD } });
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const [pending] = readFileSync(f.pipeline, 'utf-8').split('## Processed');
  assert.match(pending, /jobs\.example\.test\/303/, 'a row whose role disagrees with the tracker stays pending');
  assert.match(r.stdout + r.stderr, /Platform Engineer/, 'the mismatch is named');
});

test('a second --from-tracker run changes nothing', (t) => {
  const f = fixture(t);
  assert.equal(f.run('--from-tracker').status, 0);
  const once = readFileSync(f.pipeline, 'utf-8');
  const again = f.run('--from-tracker');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readFileSync(f.pipeline, 'utf-8'), once, 'the second run must not rewrite the file');
  assert.match(again.stdout, /already in sync/);
});

test('a row whose report is missing moves with the tracker number, not a dead link', (t) => {
  const f = fixture(t, TRACKER_DEFAULT, { reports: {} });
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const [pending, processed] = readFileSync(f.pipeline, 'utf-8').split('## Processed');
  assert.match(pending, /jobs\.example\.test\/101/, 'no URL can be read from a report that is not on disk');
  assert.doesNotMatch(processed, /reports\/12-example\.md/);
});

test('a SKIP tracker row moves as a SKIP row, not as a numbered one', (t) => {
  const tracker = TRACKER_DEFAULT.replace('| 4.2/5 | Applied |', '| 4.2/5 | SKIP |');
  const f = fixture(t, tracker, { reports: { '12-example.md': REPORT } });
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const [, processed] = readFileSync(f.pipeline, 'utf-8').split('## Processed');
  assert.match(processed, /SKIP/, 'the processed row keeps the tracker status');
  assert.doesNotMatch(processed, /reports\/12-example\.md/, 'a SKIP row carries no report link');
});

test('a SKIP row written with markdown decoration still moves as SKIP', (t) => {
  const tracker = TRACKER_DEFAULT.replace('| 4.2/5 | Applied |', '| 4.2/5 | **SKIP** |');
  const f = fixture(t, tracker, { reports: { '12-example.md': REPORT } });
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const [, processed] = readFileSync(f.pipeline, 'utf-8').split('## Processed');
  assert.match(processed, /SKIP/, 'a decorated SKIP is still a SKIP');
  assert.doesNotMatch(processed, /reports\/12-example\.md/, 'a SKIP row carries no report link');
});

test('the processed link is labelled with the report number, not the tracker #', (t) => {
  // A merge that finds the number taken renumbers the row: report 12 can live on
  // tracker row 40.
  const tracker = TRACKER_DEFAULT.replace('| 12 | 2026-12-20 |', '| 40 | 2026-12-20 |');
  const f = fixture(t, tracker, { reports: { '12-example.md': REPORT } });
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const [, processed] = readFileSync(f.pipeline, 'utf-8').split('## Processed');
  assert.match(processed, /\[12\]\((?:\.\.\/)?reports\/12-example\.md\)/, 'the label is the report number');
  assert.doesNotMatch(processed, /\[40\]/);
});
