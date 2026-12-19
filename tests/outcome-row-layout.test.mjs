// tests/outcome-row-layout.test.mjs — outcome.mjs reads the tracker rows
// set-status.mjs reads: indented rows and rows whose cells are separated by
// tabs (#9536).
//
// outcome.mjs resolved the columns and parsed the rows without parse options,
// while set-status.mjs reads the tracker with { allowTabs: true,
// allowIndentation: true }. A row it could not parse was not a row it could
// select, so the outcome could not be recorded at all: "No tracker row with
// #2", exit 2. The same gap #9213 closed in reserve-report-num.mjs.
//
// Both sites (the selector and the re-read under the journal lock) now parse
// with set-status's options, and set-status still does the writing, so the
// layouts survive the update.
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const HEADER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|---|---|---|---|---|---|---|---|',
];
const ROW1 = '| 1 | 2026-02-01 | A Co | Engineer | 4.2/5 | Applied | ❌ | — | x |';
const ROW2 = '  | 2 | 2026-02-01 | B Co | Engineer | 4.2/5 | Applied | ❌ | — | x |';
const ROW3 = '| 3\t2026-02-01\tC Co\tEngineer\t4.2/5\tApplied\t❌\t—\tx |';

/** Run outcome.mjs on a fresh copy of the tracker; report what it changed. */
function outcome(args) {
  const root = mkdtempSync(join(tmpdir(), 'outcome-row-layout-test-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    const tracker = join(root, 'data', 'applications.md');
    const before = [...HEADER, ROW1, ROW2, ROW3, ''].join('\n');
    writeFileSync(tracker, before);
    const r = spawnSync(process.execPath, [join(ROOT, 'outcome.mjs'), ...args], {
      cwd: root,
      encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker, CAREER_OPS_DATA_DIR: '' },
    });
    const after = readFileSync(tracker, 'utf-8').split('\n');
    return {
      status: r.status,
      stdout: r.stdout,
      stderr: r.stderr,
      lines: after,
      before,
      changed: after.join('\n') !== before,
      journalWritten: existsSync(join(root, 'data', 'outcomes')),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

console.log('\noutcome.mjs — an indented or tab-separated tracker row can take an outcome');

ok('a dry run selects the indented row #2', () => {
  const r = outcome(['2', 'rejected', '--dry-run']);
  assert.strictEqual(r.status, 0, `expected success, got ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /#2 B Co/);
  assert.strictEqual(r.journalWritten, false, 'a dry run wrote an outcome journal');
});

ok('a dry run selects the tab-separated row #3', () => {
  const r = outcome(['3', 'rejected', '--dry-run']);
  assert.strictEqual(r.status, 0, `expected success, got ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /#3 C Co/);
  assert.strictEqual(r.journalWritten, false, 'a dry run wrote an outcome journal');
});

ok('a company selector finds the indented row', () => {
  const r = outcome(['B Co', 'rejected', '--dry-run']);
  assert.strictEqual(r.status, 0, `expected success, got ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /#2 B Co/);
});

ok('recording an outcome on the indented row sets it to Rejected and keeps the indentation', () => {
  // THE BUG: this exited 2 with "No tracker row with #2".
  const r = outcome(['2', 'rejected']);
  assert.strictEqual(r.status, 0, `expected success, got ${r.status}: ${r.stderr}`);
  assert.strictEqual(r.lines[5], '  | 2 | 2026-02-01 | B Co | Engineer | 4.2/5 | Rejected | ❌ | — | x; Application rejected |');
  assert.strictEqual(r.lines[4], ROW1, 'row #1 changed');
  assert.strictEqual(r.lines[6], ROW3, 'the tab-separated row changed');
  assert.strictEqual(r.journalWritten, true, 'no outcome journal was written');
});

ok('recording an outcome on the tab-separated row sets it to Rejected and keeps the tabs', () => {
  const r = outcome(['3', 'rejected']);
  assert.strictEqual(r.status, 0, `expected success, got ${r.status}: ${r.stderr}`);
  assert.strictEqual(r.lines[6], '| 3\t2026-02-01\tC Co\tEngineer\t4.2/5\tRejected\t❌\t—\tx; Application rejected |');
  assert.strictEqual(r.lines[4], ROW1, 'row #1 changed');
  assert.strictEqual(r.lines[5], ROW2, 'the indented row changed');
});
