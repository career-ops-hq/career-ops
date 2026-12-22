// parseCompText reads "a year" after a money figure as the figure's period, so
// a payroll word later in the text ("paid bi-weekly", "paid monthly") does not
// multiply an annual salary.
// Run: node --test tests/comp-fields-a-year.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';
import { periodOriginal } from '../lib/pay-record.mjs';

const read = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period, p.statedPeriod];
};

test('"a year" after the figure is annual pay, and a later payroll word does not multiply it', () => {
  assert.deepEqual(read('$120,000 a year, paid bi-weekly'), [120000, 120000, 'USD', 'year', 'year']);
  assert.deepEqual(read('$100,000 - $120,000 a year, paid weekly'), [100000, 120000, 'USD', 'year', 'year']);
  assert.deepEqual(read('$100,000-$120,000 a year paid semi-monthly'), [100000, 120000, 'USD', 'year', 'year']);
  assert.deepEqual(read('£45,000 a year (paid monthly)'), [45000, 45000, 'GBP', 'year', 'year']);
  assert.deepEqual(read('£30,000 a year pro rata, paid monthly'), [30000, 30000, 'GBP', 'year', 'year']);
  assert.deepEqual(read('USD 120,000 a year, paid bi-weekly'), [120000, 120000, 'USD', 'year', 'year']);
  assert.deepEqual(read('120k a year, paid monthly'), [120000, 120000, null, 'year', 'year']);
  assert.deepEqual(read('$90,000 - $110,000 a yr, paid monthly'), [90000, 110000, 'USD', 'year', 'year']);
  assert.deepEqual(read('Up to $120,000 a year, paid twice a month'), [null, 120000, 'USD', 'year', 'year']);
  assert.equal(periodOriginal('$120,000 a year, paid bi-weekly'), 'year');
});

test('"a year" alone still reads as yearly pay', () => {
  assert.deepEqual(read('$120,000 a year'), [120000, 120000, 'USD', 'year', 'year']);
  assert.deepEqual(read('$120k a year + bonus paid quarterly'), [120000, 120000, 'USD', 'year', 'year']);
});

test('a "+" after the figure does not separate it from its period', () => {
  // "a year", "a day" and "a week": the payroll word after them used to win.
  assert.deepEqual(read('$120,000+ a year, paid monthly'), [120000, null, 'USD', 'year', 'year']);
  assert.deepEqual(read('$120K+ a year, paid biweekly'), [120000, null, 'USD', 'year', 'year']);
  assert.deepEqual(read('$120,000 + a yr, paid monthly'), [120000, null, 'USD', 'year', 'year']);
  assert.deepEqual(read('$100,000 - $120,000+ a year, paid monthly'), [100000, 120000, 'USD', 'year', 'year']);
  assert.deepEqual(read('120,000+ USD a year, paid monthly'), [120000, null, 'USD', 'year', 'year']);
  assert.deepEqual(read('$200+ a day, paid weekly'), [52000, null, 'USD', 'year', 'day']);
  assert.deepEqual(read('$1,000+ a week, paid monthly'), [52000, null, 'USD', 'year', 'week']);
  // The UK shorthand uses the same test: "£500+ pd" gave no pay at all.
  assert.deepEqual(read('£30,000+ pa, paid monthly'), [30000, null, 'GBP', 'year', 'year']);
  assert.deepEqual(read('£500+ pd'), [130000, null, 'GBP', 'year', 'day']);
  assert.deepEqual(read('£12.50+ph'), [12.5, null, 'GBP', 'hour', 'hour']);
});

test('a "+" on a bare count is not a money figure', () => {
  // The count comes first, so tying "a year" to it would win over "monthly". The
  // maximum is left unchecked: the count also marks the pay as a floor, a
  // separate fault that these cases must not pin.
  for (const [text, min] of [['3+ a year, $8,000 monthly', 96000], ['5+ PD days, £2,500 per month', 30000]]) {
    const pay = parseCompText(text);
    assert.equal(pay.min, min, text);
    assert.equal(pay.statedPeriod, 'month', text);
  }
});

test('"a year" away from a figure is not the pay period', () => {
  // Review timing before or after the pay keeps the stated period.
  assert.deepEqual(read('Salary reviewed twice a year: £2,500 per month'), [30000, 30000, 'GBP', 'year', 'month']);
  assert.deepEqual(read('£2,500 per month, reviewed twice a year'), [30000, 30000, 'GBP', 'year', 'month']);
  assert.deepEqual(read('Reviewed once a year. $40 per hour'), [40, 40, 'USD', 'hour', 'hour']);
  // The period stated first still wins.
  assert.deepEqual(read('£12.50 an hour, paid weekly'), [12.5, 12.5, 'GBP', 'hour', 'hour']);
});
