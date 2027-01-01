// CareerViet prints DD-MM-YYYY. Date.parse happily rolled 31-02-2026 into
// 3 March, so an impossible card date produced a fabricated postedAt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePostedAt } from '../../providers/careerviet.mjs';

const VN_MIDNIGHT_OFFSET_MS = 7 * 3_600_000;

test('a DD-MM-YYYY posting date is read at Vietnam local midnight', () => {
  assert.equal(parsePostedAt('01-02-2026'), Date.UTC(2026, 1, 1) - VN_MIDNIGHT_OFFSET_MS);
});

test('a leap day in DD/MM/YYYY is accepted', () => {
  assert.equal(parsePostedAt('29/02/2024'), Date.UTC(2024, 1, 29) - VN_MIDNIGHT_OFFSET_MS);
});

test('impossible calendar dates are rejected instead of rolling over', () => {
  assert.equal(parsePostedAt('31-02-2026'), undefined);
  assert.equal(parsePostedAt('31-04-2026'), undefined);
  assert.equal(parsePostedAt('29-02-2025'), undefined);
  assert.equal(parsePostedAt('01-13-2026'), undefined);
  assert.equal(parsePostedAt('00-01-2026'), undefined);
});
