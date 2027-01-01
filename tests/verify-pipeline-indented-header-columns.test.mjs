// tests/verify-pipeline-indented-header-columns.test.mjs — an indented tracker
// with a column of the user's own must be read with that column map.
//
// verify-pipeline reads indented rows on purpose: set-status and merge-tracker
// write them (#9269), so a row indented by two spaces is a live application.
// Its column map came from resolveColumns(lines) without the same allowance,
// so an indented header was never found, the fixed nine-column order took over,
// and with a Location column every field after Role shifted by one. The row was
// read and its columns were not: a perfectly good row was reported as
// `Invalid score format: "Berlin"` - the Location cell read as the Score cell -
// with advice to fix the row by hand.
//
// The indented fallback must not outrank the live table either: an indented
// EXAMPLE table above a flush-left tracker (a shape users write) carries its own
// column order, and adopting it would misread every live row.
//
// Run: node test-all.mjs --quick --only verify-pipeline-indented-header-columns

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ROOT, NODE, rmSync } from './helpers.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'co-vp-indented-'));
const reports = join(tmp, 'reports');
mkdirSync(reports, { recursive: true });
const tracker = join(tmp, 'applications.md');

const run = (table) => {
  writeFileSync(tracker, table, 'utf-8');
  const env = { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_REPORTS: reports };
  try {
    const stdout = execFileSync(NODE, [join(ROOT, 'verify-pipeline.mjs')], {
      cwd: ROOT, env, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000,
    });
    return { status: 0, stdout };
  } catch (err) {
    return { status: err.status ?? 1, stdout: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
};

const rowErrors = (stdout) => stdout.split('\n').filter(l => /Invalid score format|columns are shifted|Non-canonical status/.test(l));

const FLUSH = '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |\n'
  + '|---|---|---|---|---|---|---|---|---|---|\n'
  + '| 1 | 2026-12-01 | Acme Corp | Senior Engineer | Berlin | 4.2/5 | Applied | ❌ | — | note |\n';

const INDENTED = '# Applications Tracker\n\n'
  + '  | # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |\n'
  + '  |---|---|---|---|---|---|---|---|---|---|\n'
  + '  | 1 | 2026-12-01 | Acme Corp | Senior Engineer | Berlin | 4.2/5 | Applied | ❌ | — | note |\n';

const EXAMPLE_ABOVE_LIVE = '# Applications Tracker\n\n'
  + '    | # | Date | Company | Role | Status | Score | PDF | Report | Notes |\n'
  + '    |---|---|---|---|---|---|---|---|---|\n'
  + '    | – | 2026-12-01 | Example Co | Example Role | Applied | 3.0/5 | ❌ | — | example |\n'
  + '\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|---|---|---|---|---|---|---|---|\n'
  + '| 2 | 2026-12-02 | Acme Corp | Senior Engineer | 4.2/5 | Applied | ❌ | — | note |\n';

test('a flush-left tracker with a Location column reads Score from the Score column', () => {
  const { status, stdout } = run(FLUSH);
  assert.equal(status, 0, stdout.split('\n').filter(l => l.startsWith('❌')).join(' | '));
  assert.match(stdout, /Pipeline Health/, 'the run reached its health summary');
  assert.deepEqual(rowErrors(stdout), []);
});

test('an indented tracker with a Location column reads Score from the Score column', () => {
  const { status, stdout } = run(INDENTED);
  assert.equal(status, 0, stdout.split('\n').filter(l => l.startsWith('❌')).join(' | '));
  assert.match(stdout, /Pipeline Health/, 'the run reached its health summary');
  assert.deepEqual(rowErrors(stdout), []);
});

test('an indented example above the live tracker does not lend it its column order', () => {
  const { status, stdout } = run(EXAMPLE_ABOVE_LIVE);
  assert.equal(status, 0, stdout.split('\n').filter(l => l.startsWith('❌')).join(' | '));
  assert.deepEqual(rowErrors(stdout), [], 'the live row is read with the live header, not the example');
});

test('a headerless tracker with an indented example elsewhere keeps the legacy order', () => {
  // santifer's case on #9808: rows with no header of their own, and an indented
  // example table further down whose column order differs (Status before Score).
  // Reading the live row with the example's order reported `Evaluated` as the
  // score; on main the row reads 4.2/5 through the legacy order.
  const table = '# Applications Tracker\n\n'
    + '| 1 | 2026-12-01 | Acme Corp | Senior Engineer | 4.2/5 | Evaluated | ❌ | — | note |\n'
    + '| 2 | 2026-12-02 | Beta Ltd | Staff Eng | 3.8/5 | Evaluated | ❌ | — | note |\n'
    + '\n'
    + 'For example:\n'
    + '\n'
    + '    | # | Date | Company | Role | Status | Score | PDF | Report | Notes |\n'
    + '    |---|---|---|---|---|---|---|---|---|\n'
    + '    | – | 2026-12-01 | Example Co | Example Role | Evaluated | 3.0/5 | ❌ | — | example |\n';
  const { status, stdout } = run(table);
  assert.equal(status, 0, stdout.split('\n').filter(l => l.startsWith('❌')).join(' | '));
  assert.deepEqual(rowErrors(stdout), [], 'the live rows keep the legacy order');
});

test('an indented example above headerless rows does not lend them its column order', () => {
  // santifer's second case on #9808: a worked example written exactly like a
  // header (header, separator, one sample row) above two rows that have no header
  // of their own. The example's order must not be lent to the real rows, or each
  // of them reads status "4.2/5" and score "Evaluated".
  const table = '# Applications Tracker\n\n'
    + '    | # | Date | Company | Role | Status | Score | PDF | Report | Notes |\n'
    + '    |---|---|---|---|---|---|---|---|---|\n'
    + '    | – | 2026-12-01 | Example Co | Example Role | Evaluated | 3.0/5 | ❌ | — | example |\n'
    + '\n'
    + '| 1 | 2026-12-01 | Acme Corp | Senior Engineer | 4.2/5 | Evaluated | ❌ | — | note |\n'
    + '| 2 | 2026-12-02 | Beta Ltd | Staff Eng | 3.8/5 | Evaluated | ❌ | — | note2 |\n';
  const { status, stdout } = run(table);
  assert.equal(status, 0, stdout.split('\n').filter(l => l.startsWith('❌')).join(' | '));
  assert.deepEqual(rowErrors(stdout), [], 'the real rows keep the legacy order');
});

test('cleanup', () => {
  rmSync(tmp, { recursive: true, force: true });
});
