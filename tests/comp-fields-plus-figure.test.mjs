// parseCompText keeps the period of a figure written with "+": the plus in
// "$120,000+ a year" used to separate the two, so a later payroll word ("paid
// monthly") multiplied an annual salary.
// Run: node --test tests/comp-fields-plus-figure.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';

const read = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period, p.statedPeriod];
};

test('a "+" after the figure does not separate it from its period', () => {
  // "a year", "a day" and "a week": the payroll word after them used to win.
  assert.deepEqual(read('$120,000+ a year, paid monthly'), [120000, null, 'USD', 'year', 'year']);
  assert.deepEqual(read('$120K+ a year, paid biweekly'), [120000, null, 'USD', 'year', 'year']);
  assert.deepEqual(read('$120,000 + a yr, paid monthly'), [120000, null, 'USD', 'year', 'year']);
  assert.deepEqual(read('120,000+ USD a year, paid monthly'), [120000, null, 'USD', 'year', 'year']);
  assert.deepEqual(read('$200+ a day, paid weekly'), [52000, null, 'USD', 'year', 'day']);
  assert.deepEqual(read('$1,000+ a week, paid monthly'), [52000, null, 'USD', 'year', 'week']);
  // The UK shorthand uses the same test: "£500+ pd" gave no pay at all.
  assert.deepEqual(read('£30,000+ pa, paid monthly'), [30000, null, 'GBP', 'year', 'year']);
  assert.deepEqual(read('£500+ pd'), [130000, null, 'GBP', 'year', 'day']);
  assert.deepEqual(read('£12.50+ph'), [12.5, null, 'GBP', 'hour', 'hour']);
  // More than one blank behind the plus.
  assert.deepEqual(read('£500+  pd'), [130000, null, 'GBP', 'year', 'day']);
  assert.deepEqual(read('£30,000+   pa, paid monthly'), [30000, null, 'GBP', 'year', 'year']);
  assert.deepEqual(read('$120,000 +  a year, paid monthly'), [120000, null, 'USD', 'year', 'year']);
  // A range closes at its top figure, "+" or not.
  assert.deepEqual(read('$100,000 - $120,000+ a year, paid monthly'), [100000, 120000, 'USD', 'year', 'year']);
  // Nor is the maximum after a code: only the period is read through "USD+".
  const code = parseCompText('120,000 USD+ a year, paid monthly');
  assert.deepEqual([code.min, code.statedPeriod], [120000, 'year']);
});

test('a currency code behind the figure does not separate it from its period either', () => {
  assert.deepEqual(read('30,000 GBP pa, paid monthly'), [30000, 30000, 'GBP', 'year', 'year']);
  assert.deepEqual(read('30,000+ GBP pa'), [30000, null, 'GBP', 'year', 'year']);
  assert.deepEqual(read('30,000+ GBP pa, paid monthly'), [30000, null, 'GBP', 'year', 'year']);
  assert.deepEqual(read('30,000 - 35,000+ GBP pa, paid monthly'), [30000, 35000, 'GBP', 'year', 'year']);
  assert.deepEqual(read('500+ GBP pd'), [130000, null, 'GBP', 'year', 'day']);
  // Joined to the code, as the shorthand can be to the figure.
  assert.deepEqual(read('£30,000 GBPpa, paid monthly'), [30000, 30000, 'GBP', 'year', 'year']);
  assert.deepEqual(read('£3,000+ GBPpm'), [36000, null, 'GBP', 'year', 'month']);
});

test('"pm" and "pw" take the "+" as well', () => {
  for (const text of ['£3,000+ pm', '£3,000+pm', '£3,000+ p.m.', '3,000+ GBP pm', '£3,000+ pm, paid weekly', '£3,000+ pm shift allowance included']) {
    assert.deepEqual(read(text), [36000, null, 'GBP', 'year', 'month'], text);
  }
  for (const text of ['£700+ pw', '£700+ p/w', '700+ GBP pw', '£700+ pw, paid monthly']) {
    assert.deepEqual(read(text), [36400, null, 'GBP', 'year', 'week'], text);
  }
  assert.deepEqual(read('£2,500 - £3,000+ pm'), [30000, 36000, 'GBP', 'year', 'month']);
  // Still a job title behind the plus.
  assert.deepEqual(read('$180k+ PM role'), [180000, null, 'USD', 'year', null]);
});

test('a plus that introduces the next item leaves the figure its own period', () => {
  // Read as "per day", the training days of a teaching post made it 11,700,000 a year.
  for (const text of [
    '£45,000 + PD days', '£45,000+ PD days', '£45,000 +  PD days', '£45,000+  PD days', '£45,000+\n\nPD budget', '£45,000 PD days', '£45,000 P.D. days', '£45,000 + PD budget', '£45,000 + PH',
    '45,000 GBP PD days', '45,000 GBP + PD days', '£45,000 + pm tools',
  ]) {
    const pay = parseCompText(text);
    assert.deepEqual([pay.min, pay.period, pay.statedPeriod], [45000, 'year', null], text);
  }
  assert.deepEqual(read('£30,000 + pa, paid monthly'), [30000, null, 'GBP', 'year', 'year']);
  // The other periods, and a day rate in front of "day shift", are not training days.
  assert.deepEqual(read('£25 ph day shift'), [25, 25, 'GBP', 'hour', 'hour']);
  assert.deepEqual(read('£30,000 pa day shift, paid monthly'), [30000, 30000, 'GBP', 'year', 'year']);
  assert.deepEqual(read('£150 pd day shift'), [39000, 39000, 'GBP', 'year', 'day']);
});

test('a "+" on a bare count is not a money figure', () => {
  // The count comes first, so tying "a year" to it would win over "monthly". The
  // maximum is left unchecked: the count also marks the pay as a floor, a
  // separate fault that these cases must not pin.
  for (const [text, min] of [['3+ a year, $8,000 monthly', 96000], ['5+ PD days, £2,500 per month', 30000], ['3+ CADA year, $8,000 monthly', 96000]]) {
    const pay = parseCompText(text);
    assert.equal(pay.min, min, text);
    assert.equal(pay.statedPeriod, 'month', text);
  }
});
