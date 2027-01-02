// tests/stats-report-pct-notes-link.test.mjs — stats.mjs computeTrackerStats
// A customized tracker with no Report column (or an empty Report cell) keeps
// its report link in Notes as merge-tracker.mjs writes it,
// `Report: [N](reports/…).` — the layout merge-tracker, set-status, dedup and
// verify-pipeline already read from. reportPct counted only the Report cell,
// so such a tracker reported 0% report coverage even when every row linked a
// report.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const stats = await import(pathToFileURL(join(ROOT, 'stats.mjs')).href);

test('reportPct counts a Report: link kept in Notes when there is no Report column', () => {
  const md = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Notes | URL |',
    '|---|------|---------|------|-------|--------|-----|-------|-----|',
    '| 1 | 2026-06-01 | Acme | Eng | 4.5/5 | Applied | \u2705 | Report: [1](reports/001-acme-2026-06-01.md). | https://acme.example/1 |',
    '| 2 | 2026-06-02 | Beta | Eng | 3.5/5 | Evaluated | \u274c | note | https://beta.example/2 |',
  ].join('\n');
  const t = stats.computeTrackerStats(md);
  assert.equal(t.total, 2);
  assert.equal(t.reportPct, 50);
});

test('reportPct counts a Notes Report: link when the Report cell is an empty placeholder', () => {
  const md = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|-----|',
    '| 1 | 2026-06-01 | Acme | Eng | 4.5/5 | Applied | \u2705 | \u274c | Report: [1](reports/001-acme-2026-06-01.md). | https://acme.example/1 |',
  ].join('\n');
  const t = stats.computeTrackerStats(md);
  assert.equal(t.reportPct, 100);
});

test('a plain Notes link without the Report: marker does not count as a report', () => {
  const md = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Notes | URL |',
    '|---|------|---------|------|-------|--------|-----|-------|-----|',
    '| 1 | 2026-06-01 | Acme | Eng | 4.5/5 | Applied | \u2705 | see [job](https://acme.example/1) | https://acme.example/1 |',
  ].join('\n');
  const t = stats.computeTrackerStats(md);
  assert.equal(t.reportPct, 0);
});
