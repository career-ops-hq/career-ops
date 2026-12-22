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

import { parseTrackerRows as findRows } from '../find.mjs';
import { parseTrackerRows as velocityRows } from '../funnel-velocity.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEPARATOR = '|---|---|---|---|---|---|---|---|---|';
const ROW = (n, company, role) => `| ${n} | 2026-12-0${n} | ${company} | ${role} | 4.2/5 | Applied | yes | r${n} | note${n} |`;

const flush = [HEADER, SEPARATOR, ROW(1, 'Acme', 'Eng'), ROW(2, 'Beta', 'Dev')].join('\n');
const indented = flush.split('\n').map((line) => `  ${line}`).join('\n');

const shape = (rows) => rows.map((r) => [r.num ?? r.trackerNum, r.company, r.role, r.score, r.status]);

test('find reads an indented tracker exactly as it reads a flush-left one', () => {
  assert.deepEqual(shape(findRows(indented)), shape(findRows(flush)));
  assert.equal(findRows(indented).length, 2, 'both rows are found');
});

test('funnel-velocity reads an indented tracker exactly as it reads a flush-left one', () => {
  assert.deepEqual(shape(velocityRows(indented)), shape(velocityRows(flush)));
  assert.equal(velocityRows(indented).length, 2, 'both rows are counted');
});
