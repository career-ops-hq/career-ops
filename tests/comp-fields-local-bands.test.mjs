// parseCompText next to pay periods in other languages: bands on separate lines
// with different units are refused, a cadence label ("Mensuel:") names the period
// of its figure, and a review phrase names none.
// Run: node --test tests/comp-fields-local-bands.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';
import { compensationPeriod } from '../providers/_salary-text.mjs';
import { extractJdComp } from '../prescore.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

test('a monthly and a yearly band on separate lines are not one range', () => {
  // The second line was multiplied by 12 with the first: a maximum of 540,000.
  for (const text of [
    '£2,000 - £2,500 pcm\n£40,000 - £45,000 por año',
    '€3.000 - €3.500 al mes\n€40.000 - €45.000 al año',
    '€3.000 - €3.500 per month\n€40.000 - €45.000 brutto pro Jahr',
    '€40.000 - €45.000 jährlich\n€3.000 - €3.500 monatlich',
  ]) assert.equal(parseCompText(text), null, text);
  // The same unit in two languages, or on one line only, is still one range.
  assert.deepEqual(range('€40.000 - €45.000 al año\n€50.000 - €55.000 per year'), [40000, 55000, 'EUR', 'year']);
  assert.deepEqual(range('€40.000 - €45.000 al año\n€50.000 - €55.000'), [40000, 55000, 'EUR', 'year']);
});

test('a cadence label names the period of its figure', () => {
  assert.deepEqual(range('Mensuel: €3.000 - €3.500 (soit €42.000 par an)'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('Monatlich brutto: €3.000 - €3.500, 60 Tage pro Jahr remote'), [36000, 42000, 'EUR', 'year']);
  // A label that counts something else does not.
  assert.deepEqual(range('Bonus jährlich: €3.000 - €3.500 per month'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('30 días al año: €3.000 - €3.500 per month'), [36000, 42000, 'EUR', 'year']);
});

test('a review phrase after the figure names no period', () => {
  assert.deepEqual(range('€3.000 - €3.500 (annuale revisione), paid monthly'), [36000, 42000, 'EUR', 'year']);
  assert.deepEqual(range('€3.000 - €3.500 annual review, paid monthly'), [36000, 42000, 'EUR', 'year']);
});

test('"pcm" follows a figure grouped with a space that has decimals, or with a thin space', () => {
  for (const text of ['£10 000.50 pcm', '£10\u2009000 pcm']) {
    assert.equal(compensationPeriod(text), 'monthly', JSON.stringify(text));
    assert.deepEqual(extractJdComp(`Salary: ${text}`).annual, [], JSON.stringify(text));
  }
  assert.deepEqual(range('£10\u2009000 pcm'), [120000, 120000, 'GBP', 'year']);
  assert.deepEqual(range('£10 000.50 pcm'), [120006, 120006, 'GBP', 'year']);
});
