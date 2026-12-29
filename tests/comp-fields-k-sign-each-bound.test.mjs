// tests/comp-fields-k-sign-each-bound.test.mjs: "k€" written on each bound of
// a pay range reads as that range.
//
// French postings write thousands of euros as "k€" after each figure: "40k€ -
// 50k€", "40 k€ - 50 k€ brut annuel". normalizeEuropeanAmounts() moved a
// trailing currency sign in front of its figure only when the sign touched the
// digits, so a "k" in between left "40k€" unread and the posting with no pay at
// all, while "40-50 k€" (one sign for the range) already parsed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCompText } from '../lib/comp-fields.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

test('"k€" on each bound of a range reads as a range', () => {
  assert.deepEqual(range('40k€ - 50k€'), [40000, 50000, 'EUR', 'year']);
  assert.deepEqual(range('40 k€ - 50 k€ brut annuel'), [40000, 50000, 'EUR', 'year']);
  assert.deepEqual(range('Salaire : 45K€ - 55K€'), [45000, 55000, 'EUR', 'year']);
  assert.deepEqual(range('60k£ - 70k£'), [60000, 70000, 'GBP', 'year']);
});

test('a single "k€" figure reads as that figure', () => {
  assert.deepEqual(range('Rémunération : 45k€ par an'), [45000, 45000, 'EUR', 'year']);
});

test('notations that already parsed are unchanged', () => {
  assert.deepEqual(range('40-50 k€'), [40000, 50000, 'EUR', 'year']);
  assert.deepEqual(range('45.000 € - 60.000 € per annum'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('€40k - €50k'), [40000, 50000, 'EUR', 'year']);
  assert.deepEqual(range('$120,000 - $140,000'), [120000, 140000, 'USD', 'year']);
  assert.equal(parseCompText('Une équipe de 40 personnes'), null);
});
