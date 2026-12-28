// reconcile-pipeline.mjs --from-tracker (#5124): a posting evaluated outside
// batch mode reaches applications.md and stays in pipeline.md "Pendientes",
// where the next scan re-surfaces it and it is triaged again. The reporter
// counted 57 of 346 pending rows that were already in the tracker.
//
// The tracker is matched on the canonical posting URL (normalizeUrl), the same
// key merge-tracker.mjs dedupes on. A row whose role disagrees with the
// tracker's is listed, never moved: one URL re-posted under another title is
// not the application the tracker row records.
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
- [ ] https://jobs.example.test/303 | Third Company | Data Engineer | Remote

## Processed

`;

const TRACKER = `# Applications

| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 12 | 2026-12-20 | Example Company | [https://jobs.example.test/101](https://jobs.example.test/101) | Senior Engineer | 4.2/5 | Applied | ✅ | [12](reports/12-example.md) | applied by hand |
| 13 | 2026-12-21 | Third Company | [https://jobs.example.test/303](https://jobs.example.test/303) | Platform Engineer | 3.8/5 | Applied | ❌ | - | title differs |
`;

const REPORT = `# Evaluation: Example Company — Senior Engineer

**Score:** 4.2/5
**PDF:** reports/12-example.pdf
`;

function fixture(t, tracker = TRACKER) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-from-tracker-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  const pipeline = join(root, 'data', 'pipeline.md');
  const trackerFile = join(root, 'data', 'applications.md');
  writeFileSync(pipeline, PIPELINE);
  writeFileSync(trackerFile, tracker);
  writeFileSync(join(root, 'reports', '12-example.md'), REPORT);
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

test('--from-tracker moves the tracked posting to Processed with its report number and score', (t) => {
  const f = fixture(t);
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(f.pipeline, 'utf-8');
  const [pending, processed] = text.split('## Processed');
  assert.doesNotMatch(pending, /jobs\.example\.test\/101/, 'the tracked posting must leave Pendientes');
  assert.match(processed, /\[12\]\((?:\.\.\/)?reports\/12-example\.md\)/, 'the moved row links the tracker report');
  assert.match(processed, /4\.2\/5/, 'the moved row keeps the tracker score');
  assert.match(processed, /PDF ✅/, 'the moved row keeps the tracker PDF flag');
  // The untracked posting is untouched.
  assert.match(pending, /jobs\.example\.test\/202/);
});

test('--from-tracker lists a role mismatch and leaves the row pending', (t) => {
  const f = fixture(t);
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(f.pipeline, 'utf-8');
  const [pending] = text.split('## Processed');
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

test('a tracker row with no report file still moves, without a dead report link', (t) => {
  const tracker = TRACKER.replace('[12](reports/12-example.md)', '-');
  const f = fixture(t, tracker);
  rmSync(join(f.root, 'reports', '12-example.md'));
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  const [, processed] = readFileSync(f.pipeline, 'utf-8').split('## Processed');
  assert.doesNotMatch(processed, /reports\/12-example\.md/, 'no link to a report that does not exist');
  assert.match(processed, /#12/, 'the tracker number is still recorded');
});

test('a tracker with no URL column is refused with a reason, not silently skipped', (t) => {
  const tracker = TRACKER.replace('| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|---|',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|')
    .replace(/\[(https:\/\/jobs\.example\.test\/\d+)\]\(https:\/\/jobs\.example\.test\/\d+\)/g, '-');
  const f = fixture(t, tracker);
  const r = f.run('--from-tracker');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /no Via\/URL column/);
  assert.match(readFileSync(f.pipeline, 'utf-8').split('## Processed')[0], /jobs\.example\.test\/101/);
});
