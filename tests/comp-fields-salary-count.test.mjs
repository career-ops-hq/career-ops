// Reproduction coverage for salary counts adjacent to monthly pay.
// Run: node --test tests/comp-fields-salary-count.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';

const annual = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period, p.statedPeriod];
};

test('salary counts annualise monthly figures at the stated count', () => {
  assert.deepEqual(annual('EUR 4.200 brutto x 14'), [58800, 58800, 'EUR', 'year', 'month']);
  assert.deepEqual(annual('CHF 9,000 x 13'), [117000, 117000, 'CHF', 'year', 'month']);
  assert.deepEqual(annual('€4.000 x 14'), [56000, 56000, 'EUR', 'year', 'month']);
  assert.deepEqual(annual('€ 3.500 brutto/Monat (14x jährlich)'), [49000, 49000, 'EUR', 'year', 'month']);
  assert.deepEqual(annual('€4.000 brutto/Monat, 14 Gehälter'), [56000, 56000, 'EUR', 'year', 'month']);
  assert.deepEqual(annual('4.000 € brutto/Monat (13 Monatsgehälter)'), [52000, 52000, 'EUR', 'year', 'month']);
  assert.deepEqual(annual('9.000 CHF/Monat × 13'), [117000, 117000, 'CHF', 'year', 'month']);
  assert.deepEqual(annual('€3,000 per month, 14 salaries'), [42000, 42000, 'EUR', 'year', 'month']);
});
