// tests/tracker-indented-rows-readers.test.mjs — an indented tracker is a
// tracker, not an empty one.
//
// set-status and merge-tracker preserve an indented layout (#9269), and
// verify-pipeline and close-stale read those rows on purpose. find and
// funnel-velocity called parseTrackerRow without the same allowance, so the
// same file answered "no matches" and reported an empty funnel while every
// other reader saw the rows.
//
// Run: node --test tests/tracker-indented-rows-readers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { parseTrackerRows as findRows } from '../find.mjs';
import { analyze, renderSummary } from '../funnel-velocity.mjs';
import { loadBenchmarks } from '../funnel-velocity.mjs';
import { parseTrackerRows as velocityRows } from '../funnel-velocity.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEPARATOR = '|---|---|---|---|---|---|---|---|---|';
const ROW = (n, company, role) => `| ${n} | 2026-12-0${n} | ${company} | ${role} | 4.2/5 | Applied | yes | r${n} | note${n} |`;

const flush = [HEADER, SEPARATOR, ROW(1, 'Acme', 'Eng'), ROW(2, 'Beta', 'Dev')].join('\n');
const indented = flush.split('\n').map((line) => `  ${line}`).join('\n');

// The shipped template, not the developer's own config/benchmarks.yml: a
// malformed local file would otherwise throw here and take every case in this
// suite with it (CodeRabbit, #9865).
const benchmarks = loadBenchmarks(fileURLToPath(new URL('../templates/benchmarks.yml', import.meta.url)));

const shape = (rows) => rows.map((r) => [r.num ?? r.trackerNum, r.company, r.role, r.score, r.status]);

test('find reads an indented tracker exactly as it reads a flush-left one', () => {
  assert.deepEqual(shape(findRows(indented)), shape(findRows(flush)));
  assert.equal(findRows(indented).length, 2, 'both rows are found');
});

test('funnel-velocity reads an indented tracker exactly as it reads a flush-left one', () => {
  assert.deepEqual(shape(velocityRows(indented)), shape(velocityRows(flush)));
  assert.equal(velocityRows(indented).length, 2, 'both rows are counted');
});

test('the calibration counts an indented tracker, not only its rows', () => {
  // funnel-velocity reads the rows through parseTrackerRows and the counts
  // through stats.mjs. Both had to learn the layout: with the counts skipping
  // it, the summary said "no applications sent yet" directly above the
  // waiting applications it had just listed.
  const result = analyze({ trackerContent: indented, logContent: '', benchmarks, states: {}, todayStr: '2026-12-24' });
  assert.equal(result.dataQuality.trackerRows, 2, 'both rows are read');
  assert.equal(result.calibration.everApplied, 2, 'both rows reach the funnel');
  const summary = renderSummary(result, '2026-12-24');
  assert.ok(!summary.includes('no applications sent yet'), 'the summary does not say the funnel is empty');
});

test('a flush-left header wins over an indented example above it', () => {
  // The example orders Status before Score; the real table orders Score before
  // Status. Reading the example as the header makes an Applied row answer
  // "4.2/5" for its status (CodeRabbit, #9865).
  const example = [
    '| # | Date | Company | Role | Status | Score | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
  ].map((line) => `  ${line}`);
  const content = [...example, '', ...flush.split('\n')].join('\n');
  const rows = velocityRows(content);
  assert.equal(rows.length, 2, 'the real rows are read');
  assert.deepEqual(rows.map((r) => r.status), ['Applied', 'Applied'], 'status comes from the Status column, not the score');
  assert.deepEqual(rows.map((r) => r.score), ['4.2/5', '4.2/5']);
});
