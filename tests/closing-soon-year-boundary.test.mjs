// tests/closing-soon-year-boundary.test.mjs — a `Mon D` closing date that
// passed inside the grace window stays overdue across New Year: "deadline
// Dec 30" read on Jan 10 is last year's, not next December's.
//
// Run:  node --test tests/closing-soon-year-boundary.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { extractClosingDates, computeClosingSoon, resolveStatusFilter, ROLLOVER_GRACE_DAYS } =
  await import(pathToFileURL(join(ROOT, 'closing-soon.mjs')).href);

const JAN_10 = new Date('2027-01-10T00:00:00Z');
const dates = (text, today) => extractClosingDates(text, today).dates.map(d => d.date);

test('a December date read in January is last year\'s while inside the grace', () => {
  assert.deepEqual(dates('deadline Dec 30', JAN_10), ['2026-12-30']);
  assert.deepEqual(dates('closes Nov 15', JAN_10), ['2026-11-15']);
  // Last year's Nov 1 passed 70 days ago, past the grace: this year's stands.
  assert.equal(ROLLOVER_GRACE_DAYS, 60);
  assert.deepEqual(dates('closes Nov 1', JAN_10), ['2027-11-01']);
  // A date later this month is still this year.
  assert.deepEqual(dates('apply by Jan 20', JAN_10), ['2027-01-20']);
  assert.deepEqual(dates('deadline Jan 3', JAN_10), ['2027-01-03']);
  // Late February: a late-December date is still inside the grace.
  assert.deepEqual(dates('deadline Dec 28', new Date('2027-02-20T00:00:00Z')), ['2026-12-28']);
});

test('the December row shows as overdue in January, not dropped', () => {
  const tracker = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-12-02 | Acme | Analyst | 4.2/5 | Evaluated | ❌ | — | deadline Dec 30 |',
    '| 2 | 2026-12-02 | Globex | Designer | 4.0/5 | Evaluated | ❌ | — | closes Jan 14 |',
    '',
  ].join('\n');
  const r = computeClosingSoon(tracker, { today: JAN_10, within: 7, statuses: resolveStatusFilter('Evaluated') });
  assert.deepEqual(r.overdue.map(x => [x.num, x.daysOverdue]), [[1, 11]]);
  assert.deepEqual(r.closingSoon.map(x => [x.num, x.closes, x.daysLeft]), [[2, '2027-01-14', 4]]);
});
