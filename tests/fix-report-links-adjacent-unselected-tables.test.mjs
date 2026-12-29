// tests/fix-report-links-adjacent-unselected-tables.test.mjs — a table directly
// below another table gets its own bounds.
//
// unselectedTableBounds ran from a header to the first line that is not a pipe
// line, so when one indented table followed another with no blank line between
// them, the upper table's range covered the lower table's header and rows. The
// lower table was then read with the upper table's column order: on a different
// order its dead Report link was read out of the wrong cell and never reached
// the manual-review list, which is the only thing that reports it at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixReportLinks } from '../fix-report-links.mjs';

const HEADER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const trackerRow =
  '| 1 | 2026-07-15 | Acme | Coordinator | 3.2/5 | Applied | ❌ | [1](reports/gone1.md) | note |';
// Report is the last column here, and the third from last in the table below it.
const upperHeader = '  | # | Date | Company | Role | Score | Status | PDF | Notes | Report |';
const upperRow =
  '  | 2 | 2026-07-16 | Alpha | Analyst | 3.0/5 | Applied | ❌ | note a | [2](reports/gone2.md) |';
const lowerHeader = '  | # | Date | Company | Role | Score | Status | Report | PDF | Notes |';
const lowerRow =
  '  | 3 | 2026-07-17 | Beta | Engineer | 3.4/5 | Applied | [3](reports/gone3.md) | ❌ | note b |';

test('two adjacent indented tables each get their own bounds', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-fix-links-adjacent-'));
  try {
    mkdirSync(join(root, 'reports'), { recursive: true });
    const lines = [
      ...HEADER, trackerRow, '',
      upperHeader, '  |---|---|---|---|---|---|---|---|---|', upperRow,
      lowerHeader, '  |---|---|---|---|---|---|---|---|---|', lowerRow,
    ];
    const result = fixReportLinks(lines, root, root);
    assert.deepEqual(result.changed.map((c) => c.num), [1]);
    assert.deepEqual(result.skipped.map((s) => s.num), [2, 3]);
    const lower = result.skipped.find((s) => s.num === 3);
    assert.equal(lower.link, 'reports/gone3.md');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
