// A headerless applications table followed by another table that happens to
// carry the tracker's five required labels used to be read with THAT table's
// column positions: the applications rows above it were then parsed as if
// column 5 were Score and column 6 Status, so every field after the shift was
// wrong. A file whose first table row already reads as a tracker row has no
// header of its own, so detection must stop instead of borrowing a later one.
//
// Run: node --test tests/tracker-header-table-selection.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { detectColumns, resolveColumns, parseTrackerRow, LEGACY_COLMAP } from '../tracker-parse.mjs';

const HEADERLESS_WITH_SUMMARY = [
  '# Applications Tracker',
  '',
  '| 1 | 2026-12-01 | Acme Corp | Senior Engineer | 4.2/5 | Applied | yes | [r](reports/1-a.md) | n1 |',
  '| 2 | 2026-12-02 | Beta Ltd | Staff Eng | 3.8/5 | Interview | no | [r](reports/2-b.md) | n2 |',
  '',
  '## Summary',
  '',
  '| # | Company | Role | Score | Status |',
  '|---|---|---|---|---|',
  '| 1 | Acme Corp | Senior Engineer | 4.2/5 | Applied |',
  '',
];

test('a summary table below a headerless tracker does not lend it its columns', () => {
  assert.equal(detectColumns(HEADERLESS_WITH_SUMMARY), null, 'no header of its own to detect');
  assert.deepEqual(resolveColumns(HEADERLESS_WITH_SUMMARY), LEGACY_COLMAP);
  const row = parseTrackerRow(HEADERLESS_WITH_SUMMARY[2], resolveColumns(HEADERLESS_WITH_SUMMARY));
  assert.equal(row.company, 'Acme Corp');
  assert.equal(row.role, 'Senior Engineer');
  assert.equal(row.score, '4.2/5');
  assert.equal(row.status, 'Applied');
  assert.equal(row.notes, 'n1');
});

test('a preamble table above a headed tracker still resolves to the tracker header', () => {
  const lines = [
    '# Applications Tracker',
    '',
    '| Metric | Value |',
    '|---|---|',
    '| Applied | 2 |',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | n1 |',
  ];
  const map = detectColumns(lines);
  assert.equal(map?.score, 5);
  assert.equal(map?.status, 6);
  const row = parseTrackerRow(lines[8], resolveColumns(lines));
  assert.equal(row.score, '4.2/5');
  assert.equal(row.status, 'Applied');
});

test('a normal headed tracker is unchanged', () => {
  const lines = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | n1 | https://x.test/1 |',
  ];
  const map = detectColumns(lines);
  assert.equal(map?.url, 10);
  assert.equal(parseTrackerRow(lines[2], resolveColumns(lines)).url, 'https://x.test/1');
});

test('a headerless tracker on its own is unchanged', () => {
  const lines = ['| 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | note |'];
  assert.equal(detectColumns(lines), null);
  assert.deepEqual(resolveColumns(lines), LEGACY_COLMAP);
});

test('a header whose first label starts with a number is still a header', () => {
  const lines = [
    '| 30-day follow-up | # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| yes | 1 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | yes | r | note |',
  ];
  const map = detectColumns(lines);
  assert.equal(map?.score, 6, 'the header is read as a header, not as a row with num 30');
  assert.equal(map?.status, 7);
  const row = parseTrackerRow(lines[2], resolveColumns(lines));
  assert.equal(row.company, 'Acme');
  assert.equal(row.score, '4.2/5');
});

test('a new row keeps the headerless tracker width, not the summary table\'s', async () => {
  // The tracker below has no header of its own and nine columns; the summary
  // table under it has five. merge-tracker took the summary's header for the
  // row width, so an addition was written with five cells and the status, report
  // and notes columns were dropped without a word.
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { NODE, ROOT, isolatedBatchStatePath } = await import('./helpers.mjs');

  const dir = mkdtempSync(join(tmpdir(), 'merge-width-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'reports'), { recursive: true });
    mkdirSync(join(dir, 'additions'), { recursive: true });
    const tracker = join(dir, 'data', 'applications.md');
    writeFileSync(tracker, [
      '# Applications Tracker',
      '',
      '| 1 | 2026-12-01 | Acme Corp | Senior Engineer | 4.2/5 | Applied | yes | [r](reports/1-a.md) | n1 |',
      '',
      '## Summary',
      '',
      '| # | Company | Role | Score | Status |',
      '|---|---|---|---|---|',
      '| 1 | Acme Corp | Senior Engineer | 4.2/5 | Applied |',
      '',
    ].join('\n'));
    // The additions file is the batch runner's TSV: #, date, company, role,
    // status, score, pdf, report, notes.
    writeFileSync(join(dir, 'additions', '2-b.tsv'),
      ['2', '2026-12-02', 'Beta Ltd', 'Ops Engineer', 'Applied', '3.9/5', 'no', '[2](reports/2-beta.md)', 'n2'].join('\t'));

    execFileSync(NODE, [join(ROOT, 'merge-tracker.mjs'), '--allow-headerless'], {
      cwd: dir,
      encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_ADDITIONS: join(dir, 'additions'), CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(join(dir, 'additions')) },
    });

    const text = readFileSync(tracker, 'utf-8');
    const row = text.split('\n').find((l) => l.startsWith('| 2 |')) || '';
    const cells = row.split('|').slice(1, -1).map((c) => c.trim());
    assert.equal(cells.length, 9, `row width: ${JSON.stringify(row)}`);
    assert.equal(cells[5], 'Applied', 'status survives');
    assert.match(cells[7], /reports\/2-beta\.md/, 'report survives');
    assert.equal(cells[8], 'n2', 'notes survive');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
