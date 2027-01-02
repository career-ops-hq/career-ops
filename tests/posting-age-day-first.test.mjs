// tests/posting-age-day-first.test.mjs — a numeric posting date written
// day-first is read as that date when the US order is not a real date.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postingDate } from '../posting-age.mjs';

test('a day-first numeric date falls back to dd/mm/yyyy when mm/dd is not a real date', () => {
  assert.equal(postingDate('Date posted: 17/11/2026'), '2026-11-17');
});

test('an unambiguous US numeric date keeps its month-first reading', () => {
  assert.equal(postingDate('Date posted: 5/6/2026'), '2026-05-06');
});

test('a numeric date that is impossible in both orders is not read', () => {
  assert.equal(postingDate('Date posted: 31/04/2026'), null);
  assert.equal(postingDate('Date posted: 17/13/2026'), null);
});
