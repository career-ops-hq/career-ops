// tests/funnel-velocity-dates.test.mjs — an impossible calendar date is a bad
// date, not a rolled-over one (#9547).
//
// funnel-velocity.mjs used to accept any `YYYY-MM-DD` by shape and let V8 roll
// an impossible day forward: new Date('2026-02-30T00:00:00Z') is 2026-03-02.
// A status-log row dated 2026-02-30 was counted as a real observation while a
// row dated 2026-13-01 was reported as a bad date, and a tracker note reading
// "Applied 2026-02-30" got an elapsed count from March 2. followup-cadence.mjs
// (parseDate, computeAppliedDate) and close-stale.mjs already reject the same
// dates; this file pins funnel-velocity's two readers to that behaviour.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { daysBetween, computeWaiting } from '../funnel-velocity.mjs';
import { parseISODate, parseStatusLog } from '../lib/status-log.mjs';
import { parseStatusLogStages } from '../funnel-stages.mjs';
import { computeFunnelWithHistory } from '../stats.mjs';
import { loadCanonicalStates } from '../tracker-utils.mjs';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\nfunnel-velocity — impossible calendar dates');

const STATES = loadCanonicalStates(join(ROOT, 'templates/states.yml'));

function check(name, fn) {
  try {
    fn();
    pass(name);
  } catch (err) {
    fail(`${name}: ${err.message}`);
  }
}

check('parseISODate rejects a day the month does not have', () => {
  assert.equal(parseISODate('2026-02-30'), null);
  assert.equal(parseISODate('2026-02-31'), null);
  assert.equal(parseISODate('2026-04-31'), null);
  assert.equal(parseISODate('2026-13-01'), null);
});

check('parseISODate still reads real dates, including a leap day', () => {
  assert.equal(parseISODate('2024-02-29').toISOString(), '2024-02-29T00:00:00.000Z');
  assert.equal(parseISODate('2026-02-28').toISOString(), '2026-02-28T00:00:00.000Z');
  assert.equal(parseISODate('2026-12-31').toISOString(), '2026-12-31T00:00:00.000Z');
  assert.equal(parseISODate('2025-02-29'), null, '2025 is not a leap year');
});

check('daysBetween returns null when either end is impossible', () => {
  assert.equal(daysBetween('2026-02-28', '2026-02-31'), null);
  assert.equal(daysBetween('2026-02-30', '2026-03-02'), null);
  assert.equal(daysBetween('2026-02-28', '2026-03-02'), 2);
});

check('a status-log row with an impossible date lands in unparseable, like 2026-13-01', () => {
  const log = [
    '1\t2026-02-30\tEvaluated\tApplied\tset-status\t',
    '2\t2026-13-01\tEvaluated\tApplied\tset-status\t',
    '3\t2026-02-27\tEvaluated\tApplied\tset-status\t',
  ].join('\n');
  const parsed = parseStatusLog(log, STATES);
  assert.deepEqual(parsed.observations.map((o) => o.num), [3], 'only the real date is an observation');
  assert.deepEqual(parsed.unparseable.map((u) => [u.line, u.reason]), [
    [1, 'bad date "2026-02-30"'],
    [2, 'bad date "2026-13-01"'],
  ]);
});

check('a status-log row with an impossible date does not reach the funnel calibration reads', () => {
  const ledger = parseStatusLogStages([
    '1\t2026-02-30\tApplied\tInterview\tset-status\t',
    '2\t2026-02-13\tApplied\tInterview\tset-status\t',
  ].join('\n'));
  assert.deepEqual(ledger.map((o) => o.num), [2], 'only the row with a real date stays in the ledger');
  const funnel = computeFunnelWithHistory(new Map([[1, 'Applied'], [2, 'Applied']]), ledger);
  assert.equal(funnel.everInterview, 1, '2026-02-30 does not count as an Interview');
});

check('an "Applied 2026-02-30" note is unknown, not an elapsed count from March 2', () => {
  const w = computeWaiting([
    { num: 1, company: 'Acme', status: 'Applied', notes: 'Applied 2026-02-30 via Greenhouse' },
    { num: 2, company: 'Globex', status: 'Applied', notes: 'Applied 2026-02-28 via Lever' },
  ], new Map(), {}, '2026-03-16');
  const byNum = new Map(w.items.map((i) => [i.num, i]));
  assert.deepEqual(
    { appliedDate: byNum.get(1).appliedDate, elapsedDays: byNum.get(1).elapsedDays, dateSource: byNum.get(1).dateSource },
    { appliedDate: null, elapsedDays: null, dateSource: 'unknown' },
  );
  assert.equal(w.unknownDates, 1);
  assert.equal(byNum.get(2).appliedDate, '2026-02-28');
  assert.equal(byNum.get(2).elapsedDays, 16);
  assert.equal(byNum.get(2).dateSource, 'tracker-notes');
});
