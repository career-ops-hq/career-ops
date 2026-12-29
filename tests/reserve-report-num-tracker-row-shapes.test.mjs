// Regression: the allocator must count every tracker row set-status.mjs reads.
//
// set-status.mjs, followup-cadence.mjs and close-stale.mjs parse the tracker
// with { allowTabs: true, allowIndentation: true }, so an indented row or one
// whose cells are tab-separated is a live application they read and update.
// reserve-report-num.mjs parsed the tracker without those options and skipped
// such rows. A hand-added row (no report file) with #N in either shape was
// invisible to it, so it could hand out N again, and merge-tracker.mjs, which
// skips the same shapes, then added a second row #N.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { reserveReportNumbers, releaseReportNumbers } from '../reserve-report-num.mjs';

const HEADER = '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|------|---------|------|-------|--------|-----|--------|-------|\n';
const FIRST = '| 1 | 2026-12-01 | Acme | Engineer | 4.0/5 | Evaluated | ❌ | [001](reports/001-acme-2026-12-01.md) | |';

async function reserveWith(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'rrn-shapes-'));
  mkdirSync(join(dir, 'reports'), { recursive: true });
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data/applications.md'), HEADER + [FIRST, ...rows].join('\n') + '\n');
  writeFileSync(join(dir, 'reports/001-acme-2026-12-01.md'), '# x\n');
  // Explicit paths, so a developer's CAREER_OPS_* overrides cannot feed the count.
  const options = {
    rootDir: dir,
    reportsDir: join(dir, 'reports'),
    trackerPath: join(dir, 'data/applications.md'),
    batchStateFile: join(dir, 'batch', 'batch-state.tsv'),
  };
  const saved = process.env.CAREER_OPS_FOLLOWUPS;
  delete process.env.CAREER_OPS_FOLLOWUPS;
  try {
    const nums = await reserveReportNumbers(1, options);
    await releaseReportNumbers(nums, options);
    return nums[0];
  } finally {
    if (saved !== undefined) process.env.CAREER_OPS_FOLLOWUPS = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a plain pipe row keeps its number (control)', async () => {
  assert.equal(await reserveWith(['| 2 | 2026-12-02 | Beta | Engineer | N/A | Applied | ❌ | — | |']), 3);
});

test('an indented row keeps its number', async () => {
  assert.equal(await reserveWith(['  | 2 | 2026-12-02 | Beta | Engineer | N/A | Applied | ❌ | — | |']), 3);
});

test('a row with tab-separated cells keeps its number', async () => {
  assert.equal(await reserveWith(['|2\t2026-12-02\tBeta\tEngineer\tN/A\tApplied\t❌\t—\t|']), 3);
});

test('a report linked only from a tab-separated row keeps its number', async () => {
  assert.equal(
    await reserveWith(['|2\t2026-12-02\tBeta\tEngineer\t4.1/5\tApplied\t❌\t[005](reports/005-beta-2026-12-02.md)\t|']),
    6,
  );
});
