// stateTextAfterDate() reads the second state a Status cell names behind its
// date, so a writer and a sweep both treat `Evaluated 2026-12-01, Rejected` as
// a terminal row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateTextAfterDate } from '../tracker-parse.mjs';

for (const [cell, expected] of [
  ['Evaluated 2026-12-01, Rejected', 'Rejected'],
  ['Evaluated 2026-12-01 → Discarded', 'Discarded'],
  ['Evaluated 2026-12-01, Rejected (2026-12-02)', 'Rejected'],
  ['Evaluated 2026-12-01, Rejected on 2026-12-02', 'Rejected'],
  ['Evaluated 2026-12-01, Rejected (on 2026-12-02)', 'Rejected'],
  ['Evaluated 2026-12-01, Applied - 2026-12-02', 'Applied'],
  ['Evaluated 2026-12-01, Applied: 2026-12-02', 'Applied'],
  ['Evaluated 2026-12-01, Applied / 2026-12-02', 'Applied'],
  ['Evaluated 2026-12-01 on 2026-12-02, Rejected', 'Rejected'],
  ['Evaluated 2026-12-01, (on 2026-12-02), Rejected', 'Rejected'],
  ['**Evaluated** 2026-12-01 via referral', 'via referral'],
  ['Evaluated 2026-12-01', ''],
  ['Evaluated', ''],
]) {
  test(`stateTextAfterDate(${JSON.stringify(cell)}) is ${JSON.stringify(expected)}`, () => {
    assert.equal(stateTextAfterDate(cell), expected);
  });
}
