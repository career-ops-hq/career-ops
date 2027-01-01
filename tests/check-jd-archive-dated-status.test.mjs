// tests/check-jd-archive-dated-status.test.mjs — a Status cell with a date
// beside its state is read as that state by the tracker join.
//
// Legacy trackers carry cells like `Rejected 2026-06-01` or `**Applied**`.
// Every other reader strips that decoration first (stripStatusDecoration /
// resolveCanonicalStateId). check-jd-archive passed the raw cell straight to
// resolveCanonicalState, so a closed application read as unresolved: its
// report got a `jd-archive-review-due` warning it should not have had, and a
// dated Applied row with nothing archived was left out of the
// unarchivedApplications list.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyReportsByTrackerState, findUnarchivedApplications, checkJdArchive,
} from '../check-jd-archive.mjs';

const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

function workspace(rows) {
  const root = mkdtempSync(join(tmpdir(), 'jd-archive-dated-'));
  dirs.push(root);
  for (const dir of ['data', 'reports', 'jds']) mkdirSync(join(root, dir));
  const tracker = join(root, 'data', 'applications.md');
  writeFileSync(tracker, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n'));
  return { root, tracker, reports: join(root, 'reports'), jds: join(root, 'jds') };
}

const STATES = join(import.meta.dirname, '..', 'templates', 'states.yml');

test('a dated or bold terminal status classifies its report as terminal', () => {
  const { tracker } = workspace([
    '| 1 | 2026-09-01 | Acme | Engineer | 4.0/5 | Rejected 2026-10-01 | ❌ | [001](reports/001-acme-2026-09-01.md) | |',
    '| 2 | 2026-09-02 | Globex | Engineer | 4.0/5 | **Discarded** | ❌ | [002](reports/002-globex-2026-09-02.md) | |',
    '| 3 | 2026-09-03 | Initech | Engineer | 4.0/5 | Discarded (2026-10-02) | ❌ | [003](reports/003-initech-2026-09-03.md) | |',
  ]);
  const map = classifyReportsByTrackerState(tracker, STATES);
  assert.deepEqual([...map.entries()].sort(), [[1, 'terminal'], [2, 'terminal'], [3, 'terminal']]);
});

test('a report whose row is Rejected with a date gets no review-due finding', () => {
  const { tracker, reports, jds } = workspace([
    '| 1 | 2026-09-01 | Acme | Engineer | 4.0/5 | Rejected 2026-10-01 | ❌ | [001](reports/001-acme-2026-09-01.md) | |',
  ]);
  writeFileSync(join(reports, '001-acme-2026-09-01.md'), '# Acme\n\n**URL:** https://example.com/1\n\n## A) Summary\n\ntext\n');
  const result = checkJdArchive(reports, jds, { trackerPath: tracker, statesPath: STATES });
  assert.deepEqual(result.findings, []);
});

test('a dated Applied row with nothing archived is listed', () => {
  const { tracker, reports, jds } = workspace([
    '| 1 | 2026-09-01 | Acme | Engineer | 4.0/5 | Applied 2026-09-05 | ❌ | — | |',
    '| 2 | 2026-09-02 | Globex | Engineer | 4.0/5 | **Interview** | ❌ | — | |',
    '| 3 | 2026-09-03 | Initech | Engineer | 4.0/5 | Evaluated 2026-09-04 | ❌ | — | |',
  ]);
  const found = findUnarchivedApplications(tracker, reports, jds, STATES);
  assert.deepEqual(found.map((f) => [f.row, f.status]), [[1, 'Applied'], [2, 'Interview']]);
});
