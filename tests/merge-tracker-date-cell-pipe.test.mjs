// tests/merge-tracker-date-cell-pipe.test.mjs — buildRow() runs cell() on
// company/via/role/location/notes, but the Date, PDF and Report cells from a
// tracker-addition TSV go in raw. A `|` in the Date cell adds table cells that
// parseTrackerRow folds into the following columns, forging
// Company/Role/Score/Status on the canonical tracker row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NODE = process.execPath;
const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '',
].join('\n');
const HEADER = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes';

function mergeOne(tsv) {
  const work = mkdtempSync(join(tmpdir(), 'cops-datepipe-'));
  try {
    const tracker = join(work, 'applications.md');
    const adds = join(work, 'adds');
    mkdirSync(adds, { recursive: true });
    writeFileSync(tracker, TRACKER);
    writeFileSync(join(adds, 'a.tsv'), tsv);
    try {
      execFileSync(NODE, [join(ROOT, 'merge-tracker.mjs')], {
        encoding: 'utf-8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_ADDITIONS: adds },
      });
    } catch { /* the merge may refuse; we inspect the tracker either way */ }
    const rows = readFileSync(tracker, 'utf-8').split('\n').filter((l) => /^\|\s*\d/.test(l));
    return rows;
  } finally {
    try { rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

test('a pipe in the Date cell does not forge extra tracker columns', () => {
  const dateCell = '2026-01-01 | FakeCo | FakeRole | 5/5 | Applied | ✅ | — | fake note | https://fake.example | x';
  const rows = mergeOne(`${HEADER}\n5\t${dateCell}\tAcme\tEngineer\tEvaluated\t4.0/5\t❌\t—\tnote\n`);
  assert.equal(rows.length, 1, `expected one merged row, got ${JSON.stringify(rows)}`);
  const row = rows[0];
  // The row keeps the header's column count (9 columns + leading/trailing pipes).
  const cells = row.split('|').slice(1, -1).map((c) => c.trim());
  assert.equal(cells.length, 9, `row has ${cells.length} cells: ${row}`);
  // The trusted columns keep their intended values; the pipe text stays inside
  // the Date cell (sanitised) instead of shifting into Company/Role/Score/Status.
  assert.equal(cells[1].includes('2026-01-01'), true, `date cell: ${cells[1]}`);
  assert.equal(cells[2], 'Acme', `company column was forged: ${cells[2]}`);
  assert.equal(cells[3], 'Engineer', `role column was forged: ${cells[3]}`);
  assert.equal(cells[4], '4.0/5', `score column was forged: ${cells[4]}`);
  assert.equal(cells[5], 'Evaluated', `status column was forged: ${cells[5]}`);
});
