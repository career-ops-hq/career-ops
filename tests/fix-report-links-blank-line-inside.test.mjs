// tests/fix-report-links-blank-line-inside.test.mjs — a blank line inside the
// tracker does not end it.
//
// The repair took the table's end from the first line that is not a row, so a
// single empty line in the middle of applications.md left every row below it
// unrepaired: the checker still reported their dead Report links, and those
// rows came back under "left alone, please check by hand" as rows of a table
// that was never selected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixReportLinks } from '../fix-report-links.mjs';

const HEADER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const row = (n, report) =>
  `| ${n} | 2026-07-15 | Acme | Coordinator | 3.2/5 | Applied | ❌ | ${report} | note ${n} |`;

test('rows below a blank line inside the tracker are repaired too', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-fix-links-gap-'));
  try {
    mkdirSync(join(root, 'reports'), { recursive: true });
    writeFileSync(join(root, 'reports', '999-live.md'), '# Eval\n');
    const lines = [
      ...HEADER,
      row(1, '[40](reports/040-dead.md)'),
      '',                                             // the gap
      row(2, '[41](reports/041-dead.md)'),
      row(3, '[999](reports/999-live.md)'),           // live: must not change
      '',
    ];
    const { lines: out, changed, skipped } = fixReportLinks(lines, root, root);

    assert.deepEqual(changed.map(c => c.num), [1, 2],
      `both dead links must be repaired, got ${JSON.stringify(changed.map(c => c.num))}`);
    assert.ok(!out[4].includes('040-dead.md'), `row 1 still holds its dead link: ${out[5]}`);
    assert.ok(!out[6].includes('041-dead.md'), `row 2 below the gap still holds its dead link: ${out[7]}`);
    assert.ok(out[7].includes('999-live.md'), `the live link must stay: ${out[8]}`);
    assert.deepEqual(skipped.filter(s => s.num === 1 || s.num === 2), [],
      `a repaired row must not also be listed as left alone: ${JSON.stringify(skipped)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a repaired tab row is not also listed as left alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-fix-links-tab-'));
  try {
    mkdirSync(join(root, 'reports'), { recursive: true });
    const lines = [
      ...HEADER,
      row(1, '[40](reports/040-dead.md)'),
      '| 2\t2026-07-15\tBeta Corp\tCoordinator\t3.2/5\tApplied\t❌\t[41](reports/041-dead.md)\tnote 2 |',
      '',
    ];
    const { changed, skipped } = fixReportLinks(lines, root, root);

    assert.deepEqual(changed.map(c => c.num), [1, 2], 'both rows must be repaired');
    assert.deepEqual(skipped.filter(s => s.num === 2), [],
      `a repaired row must not also be listed as left alone: ${JSON.stringify(skipped)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
