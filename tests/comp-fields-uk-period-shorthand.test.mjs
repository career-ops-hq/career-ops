// parseCompText reads the two-letter period UK postings write after a figure:
// "£30,000pa", "£500 pd", "£12.50ph", also "p/a", "p/d", "p.a." and "p.d.",
// and the monthly and weekly "£3,500 pm" and "£600 pw".
// Run: node --test tests/comp-fields-uk-period-shorthand.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compFromReport, parseCompText } from '../lib/comp-fields.mjs';
import { periodOriginal } from '../lib/pay-record.mjs';

const read = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period, p.periodUnstated];
};

test('"pa" joined to the figure is annual pay, and a later "paid monthly" does not multiply it', () => {
  assert.deepEqual(read('£30,000pa'), [30000, 30000, 'GBP', 'year', false]);
  assert.deepEqual(read('£30,000p.a.'), [30000, 30000, 'GBP', 'year', false]);
  assert.deepEqual(read('£30,000PA'), [30000, 30000, 'GBP', 'year', false]);
  assert.deepEqual(read('GBP 30,000pa'), [30000, 30000, 'GBP', 'year', false]);
  assert.deepEqual(read('GBP 28,000 - 32,000pa'), [28000, 32000, 'GBP', 'year', false]);
  assert.deepEqual(read('GBP 30000pa - GBP 35000pa'), [30000, 35000, 'GBP', 'year', false]);
  assert.deepEqual(read('GBP 30000pa - 35000pa'), [30000, 35000, 'GBP', 'year', false]);
  assert.deepEqual(read('Salary: £30,000pa plus benefits'), [30000, 30000, 'GBP', 'year', false]);
  assert.deepEqual(read('£28,000 - £32,000pa'), [28000, 32000, 'GBP', 'year', false]);
  assert.deepEqual(read('£28k-£32kpa'), [28000, 32000, 'GBP', 'year', false]);
  assert.deepEqual(read('£30,000pa - £35,000pa'), [30000, 35000, 'GBP', 'year', false]);
  assert.deepEqual(read('£30,000 pa, paid monthly'), [30000, 30000, 'GBP', 'year', false]);
});

test('"pd" is a day rate and "ph" an hourly rate', () => {
  assert.deepEqual(read('£500pd'), [130000, 130000, 'GBP', 'year', false]);
  assert.deepEqual(read('£500 p/d'), [130000, 130000, 'GBP', 'year', false]);
  assert.deepEqual(read('£500PD'), [130000, 130000, 'GBP', 'year', false]);
  assert.deepEqual(read('GBP 500pd'), [130000, 130000, 'GBP', 'year', false]);
  assert.deepEqual(read('£400pd outside IR35'), [104000, 104000, 'GBP', 'year', false]);
  assert.deepEqual(read('£400 - £500 pd'), [104000, 130000, 'GBP', 'year', false]);
  assert.deepEqual(read('£400 - 500pd'), [104000, 130000, 'GBP', 'year', false]);
  for (const text of ['£400 to 500pd', '£400  -  500pd', '£400 and up to 500pd', 'GBP 400 - 500pd', 'GBP 400pd - 500pd', '£400pd - £500pd']) {
    assert.deepEqual(read(text), [104000, 130000, 'GBP', 'year', false], text);
  }
  assert.deepEqual(read('£12.50ph'), [12.5, 12.5, 'GBP', 'hour', false]);
  // "p/h" ends a figure as it did before, so a code after it still marks the money.
  assert.deepEqual(read('25p/h GBP'), [25, 25, 'GBP', 'hour', false]);
  assert.deepEqual(read('GBP 25p/h'), [25, 25, 'GBP', 'hour', false]);
  assert.deepEqual(read('£11.44 - £13.00ph'), [11.44, 13, 'GBP', 'hour', false]);
});

test('"pm" is monthly pay and "pw" weekly pay', () => {
  for (const text of ['£3,500pm', '£3,500 pm', '£3,500 p/m', '£3,500 p.m.', 'GBP 3,500pm', '3,500 GBP p.m.', '£3,500 p.m., paid weekly', '£3,500 pm shift allowance included', '£3,500 pm SHIFT ALLOWANCE INCLUDED']) {
    assert.deepEqual(read(text), [42000, 42000, 'GBP', 'year', false], text);
  }
  for (const text of ['£3,500 - £4,200 pm', '£3,500pm - £4,200pm', 'GBP 3,500 - 4,200pm']) {
    assert.deepEqual(read(text), [42000, 50400, 'GBP', 'year', false], text);
  }
  assert.deepEqual(read('3.500 - 4.200 EUR p.m.'), [42000, 50400, 'EUR', 'year', false]);
  for (const text of ['£600 - £750 pw', '£600pw - £750pw', '£600 - 750 P.W.', '600 - 750 GBP p/w']) {
    assert.deepEqual(read(text), [31200, 39000, 'GBP', 'year', false], text);
  }
  assert.deepEqual(read('500 EUR p.d.'), [130000, 130000, 'EUR', 'year', false]);
});

test('a job title or a time of day is not read as "pm" pay', () => {
  assert.deepEqual(read('$180k PM role'), [180000, 180000, 'USD', 'year', false]);
  assert.deepEqual(read('$150,000 - $180,000 PM'), [150000, 180000, 'USD', 'year', false]);
  for (const text of ['$22 - $25 p.m. shift', '$22 - $25 p.m. Shift', '$22 - $25 pm SHIFT']) {
    // No period is stated, so none is guessed (#8113).
    assert.deepEqual(read(text), [22, 25, 'USD', null, true], text);
  }
  assert.deepEqual(read('$25 an hour, 9 a.m. - 5 p.m.'), [25, 25, 'USD', 'hour', false]);
});

test('the letters name a period only after a money figure', () => {
  assert.deepEqual(read('PhD required, £40,000'), [40000, 40000, 'GBP', 'year', false]);
  assert.deepEqual(read('PA to the CEO, £35,000'), [35000, 35000, 'GBP', 'year', false]);
  assert.deepEqual(read('£30,000, 5 PD days'), [30000, 30000, 'GBP', 'year', false]);
  assert.deepEqual(read('GBP 25 per hour, 5PD days'), [25, 25, 'GBP', 'hour', false]);
  assert.deepEqual(read('£28,000 - £32,000 per annum, 5 PD days'), [28000, 32000, 'GBP', 'year', false]);
});

test('a report line with the shorthand on both bounds gives its range', () => {
  const report = (line) => compFromReport(`# Acme - Engineer\n\nThe posted salary is ${line}.\n`);
  for (const [line, min, max, period] of [
    ['£30,000pa - £35,000pa', 30000, 35000, 'year'],
    ['£30,000 pa - £35,000 pa', 30000, 35000, 'year'],
    ['£400pd - £500pd', 104000, 130000, 'day'],
    ['£3,500pm - £4,200pm', 42000, 50400, 'month'],
    ['£600 p.w. - £750 p.w.', 31200, 39000, 'week'],
    ['£25p/h - £30p/h', 25, 30, 'hour'],
  ]) {
    const r = report(line);
    assert.equal(r.status, 'parsed', line);
    assert.deepEqual([r.fields.comp_min, r.fields.comp_max, r.fields.comp_currency, r.statedPeriod], [min, max, 'GBP', period], line);
  }
  assert.equal(report('5PD - 10PD days').status, 'none');
});

test('the pay record names the period the shorthand states', () => {
  assert.equal(periodOriginal('£500pd', 'year'), 'day');
  assert.equal(periodOriginal('£12.50ph', 'hour'), 'hour');
  assert.equal(periodOriginal('£30,000 pa, paid monthly', 'year'), 'year');
});
