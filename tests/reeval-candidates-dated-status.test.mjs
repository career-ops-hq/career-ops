// tests/reeval-candidates-dated-status.test.mjs — a Status cell with a date
// or bold beside its state is read as that state.
//
// Legacy trackers carry cells like `Applied 2026-09-03` or
// `**Applied** 2026-09-03`. Every other tracker reader strips that decoration
// (stripStatusDecoration / resolveCanonicalStateId). reeval-candidates only
// removed the bold, so the date left the cell unresolved and the row failed
// the --status filter: it was never checked and never listed, with no warning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';
import { computeReevalCandidates, loadStates } from '../reeval-candidates.mjs';

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-09-01 | Acme | SRE | 4.0/5 | Applied | ❌ | — | |',
  '| 2 | 2026-09-01 | Globex | SRE | 4.0/5 | Applied 2026-09-03 | ❌ | — | |',
  '| 3 | 2026-09-01 | Initech | SRE | 4.0/5 | **Applied** 2026-09-03 | ❌ | — | |',
  '| 4 | 2026-09-01 | Hooli | SRE | 4.0/5 | Evaluated (2026-09-02) | ❌ | — | |',
  '| 5 | 2026-09-01 | Soylent | SRE | 4.0/5 | Rejected 2026-09-20 | ❌ | — | |',
  '',
].join('\n');

const SOURCES = [{ source: 'cv.md', exists: true, changed: '2026-10-15', basis: 'mtime' }];

test('dated and bold status cells pass the status filter', () => {
  const result = computeReevalCandidates(TRACKER, {
    sources: SOURCES,
    statuses: new Set(['Applied', 'Evaluated']),
    linkDirs: [],
    dataRoot: tmpdir(),
    states: loadStates(),
  });
  assert.equal(result.rowsChecked, 4);
  assert.deepEqual(result.candidates.map(c => [c.num, c.status]), [
    [1, 'Applied'], [2, 'Applied'], [3, 'Applied'], [4, 'Evaluated'],
  ]);
});

test('the CLI lists a dated Applied row', () => {
  const root = mkdtempSync(join(tmpdir(), 'reeval-dated-status-'));
  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
    writeFileSync(join(root, 'cv.md'), '# CV\n');
    const at = new Date(2026, 9, 15, 12, 0, 0);
    utimesSync(join(root, 'cv.md'), at, at);
    const run = spawnSync(NODE, [join(ROOT, 'reeval-candidates.mjs'), '--status', 'Applied'], {
      cwd: tmpdir(), encoding: 'utf-8', timeout: 60000,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '' },
    });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.metadata.rowsChecked, 3);
    assert.deepEqual(out.candidates.map(c => c.company), ['Acme', 'Globex', 'Initech']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
