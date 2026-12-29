// tests/tracker-tab-rows-readers.test.mjs
//
// A tracker row whose cells are tab-separated, or that is indented, is a live
// application: set-status.mjs, followup-cadence.mjs, close-stale.mjs,
// reserve-report-num.mjs and the dashboard all read one. Three readers built
// their own figures from the pipe-only split and left such a row out, so a
// tracker holding one under-reported what the user has.
//
// One case per script, each on a small fixture, so a script that starts reading
// the tracker some other way again fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeTrackerStats } from '../stats.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const HEADER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const PIPE_ROW = '| 1 | 2026-12-01 | Acme | Engineer | 4.0/5 | Evaluated | ✅ | [1](reports/1-acme.md) | ok |';
const TAB_ROW = '| 2\t2026-12-02\tBeta\tAnalyst\t4.1/5\tApplied\t✅\t[2](reports/2-beta.md)\tsecond |';

function cli(root, script, args = []) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: join(root, 'data', 'applications.md') };
  // A developer shell may point these at their own files; the fixture is the
  // subject here, so every path the child reads is pinned inside it.
  for (const key of ['CAREER_OPS_PORTALS', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_FOLLOWUPS', 'CAREER_OPS_PDF_INDEX']) delete env[key];
  const result = spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: ROOT, env, encoding: 'utf-8', timeout: 30_000 });
  assert.equal(result.error, undefined);
  return { ...result, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

test('stats counts a tab row and an indented row', () => {
  const content = [...HEADER, PIPE_ROW, TAB_ROW, '  ' + PIPE_ROW.replace('| 1 |', '| 3 |').replace('Acme', 'Gamma')].join('\n');
  const stats = computeTrackerStats(content);
  assert.equal(stats.total, 3);
  assert.equal(stats.byStatus.Applied, 1);
});

test('analyze-patterns counts a tab row as an application sent', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-tab-readers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), [...HEADER, PIPE_ROW, TAB_ROW,
    '| 3\t2026-12-03\tGamma\tAnalyst\t4.2/5\tApplied\t✅\t[3](reports/3-gamma.md)\tthird |', ''].join('\n'));
  for (const name of ['1-acme.md', '2-beta.md', '3-gamma.md']) writeFileSync(join(root, 'reports', name), '# Eval\n');
  const r = cli(root, 'analyze-patterns.mjs');
  const payload = JSON.parse(r.stdout);
  assert.equal(payload.current, 2, describeSpawn(r));
});

test('coverage-check sees a posting the tracker holds in a tab row', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-tab-cov-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  // The tracker carries a URL column, so a row names the posting it holds.
  writeFileSync(join(root, 'data', 'applications.md'), [
    '# Applications Tracker', '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|-----|',
    '| 3\t2026-12-03\tGamma\tAnalyst\t4.1/5\tEvaluated\t✅\t[3](reports/3-gamma.md)\tthird\thttps://jobs.example.test/3 |',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'reports', '3-gamma.md'), '# Eval\n');
  writeFileSync(join(root, 'portals.yml'), 'tracked_companies: []\njob_boards: []\ntitle_filter:\n  positive: []\n  negative: []\n');
  const r = cli(root, 'coverage-check.mjs', ['https://jobs.example.test/2', '--company', 'Beta', '--title', 'Analyst', '--json']);
  const payload = JSON.parse(r.stdout);
  const evidence = (payload.evidence || []).join(' | ');
  assert.match(evidence, /tracker/i, `the tab row's posting must count as known on this host: ${evidence}`);
});

// A tab-separated header whose columns are in a custom order: the legacy-header
// check validates its candidate against the first writable row, and with the
// default row options that row did not read, so the map fell back to fixed
// positions and Status was counted as Score.
test('stats reads a tab-separated header with Status before Score', () => {
  const content = [
    '|#\tDate\tCompany\tStatus\tScore\tRole\tPDF\tReport\tNotes|',
    '|---\t---\t---\t---\t---\t---\t---\t---\t---|',
    '|7\t2026-12-07\tDelta\tApplied\t4.3/5\tAnalyst\t✅\t[7](reports/7-delta.md)\tseventh|',
  ].join('\n');
  const stats = computeTrackerStats(content);
  assert.equal(stats.total, 1);
  assert.equal(stats.byStatus.Applied, 1, JSON.stringify(stats.byStatus));
});

// A tracker file can hold an example table above the real header. Its labels are
// a different order, so counting the rows below with that map reports the score as
// the status: the map has to come from the tracker's own table.
test('stats takes its column map from the tracker, not an example above it', () => {
  const content = [
    '| # | Date | Company | Status | Score | Role | PDF | Report | Notes |',
    '|---|------|---------|--------|-------|------|-----|--------|-------|',
    '| 9 | 2026-01-09 | Example Co | Hired | 9.9/5 | Example Role | ✅ | — | example |',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-12-01 | Acme | Engineer | 4.0/5 | Applied | ❌ | [1](reports/1-acme.md) | ok |',
  ].join('\n');
  const stats = computeTrackerStats(content);
  // One application, and only its own score: the example above the table is not
  // part of it, and counting its row reported an average of 7.0 and a top score
  // of 9.9 for one application scored 4.0/5 (coderabbit Minor on #10434).
  assert.equal(stats.total, 1);
  assert.equal(stats.byStatus.Applied, 1, JSON.stringify(stats.byStatus));
  assert.equal(stats.avgScore, 4);
  assert.equal(stats.topScore, 4);
});

// The same boundary on the other side: an example table pasted BELOW the tracker
// is not part of it either.
test('stats does not count an example table below the tracker', () => {
  const content = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-12-01 | Acme | Engineer | 4.0/5 | Applied | ❌ | [1](reports/1-acme.md) | ok |',
    '  | # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '  |---|------|---------|------|-------|--------|-----|--------|-------|',
    '  | 9 | 2026-01-09 | Example Co | Example Role | 9.9/5 | Hired | ✅ | — | example |',
  ].join('\n');
  const stats = computeTrackerStats(content);
  assert.equal(stats.total, 1);
  assert.equal(stats.topScore, 4);
  assert.equal(stats.byStatus.Hired, 0, JSON.stringify(stats.byStatus));
});

// analyze-patterns and coverage-check resolve their own header. Without the row
// options they read a tab-separated, reordered header as the fixed layout: the
// status came from the score cell, and coverage lost the URL so a posting the
// tracker already holds was reported as a gap (coderabbit Minor on #10434).
test('analyze-patterns reads a tab-separated header with Status before Score', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-tab-reorder-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), [
    '|#\tDate\tCompany\tStatus\tScore\tRole\tPDF\tReport\tNotes|',
    '|---\t---\t---\t---\t---\t---\t---\t---\t---|',
    '|7\t2026-12-07\tDelta\tApplied\t4.3/5\tAnalyst\t✅\t[7](reports/7-delta.md)\tseventh|',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'reports', '7-delta.md'), '# Eval\n');
  const r = cli(root, 'analyze-patterns.mjs');
  const payload = JSON.parse(r.stdout);
  assert.equal(payload.current, 1, describeSpawn(r));
});

test('coverage-check reads a tab-separated header with Status before Score', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-tab-cov-reorder-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), [
    '|#\tDate\tCompany\tStatus\tScore\tRole\tPDF\tReport\tNotes\tURL|',
    '|---\t---\t---\t---\t---\t---\t---\t---\t---\t---|',
    '|3\t2026-12-03\tGamma\tEvaluated\t4.1/5\tAnalyst\t✅\t[3](reports/3-gamma.md)\tthird\thttps://jobs.example.test/3|',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'reports', '3-gamma.md'), '# Eval\n');
  writeFileSync(join(root, 'portals.yml'), 'tracked_companies: []\njob_boards: []\ntitle_filter:\n  positive: []\n  negative: []\n');
  const r = cli(root, 'coverage-check.mjs', ['https://jobs.example.test/2', '--company', 'Beta', '--title', 'Analyst', '--json']);
  const payload = JSON.parse(r.stdout);
  const evidence = (payload.evidence || []).join(' | ');
  assert.match(evidence, /tracker/i, `the tab row's posting must count as known on this host: ${evidence}`);
});
