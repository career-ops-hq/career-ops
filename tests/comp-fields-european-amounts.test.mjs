// European number notation in lib/comp-fields.mjs: dot and apostrophe
// thousands, the decimal comma, a trailing currency symbol and the word
// "euro"/"euros".
// Run: node --test tests/comp-fields-european-amounts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText, normalizeEuropeanAmounts } from '../lib/comp-fields.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

test('a dot between groups of three is a thousands separator', () => {
  assert.deepEqual(range('€45.000 - €60.000 per year'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('Gehalt: 45.000 - 60.000 EUR'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('150.000 - 180.000 CHF per year'), [150000, 180000, 'CHF', 'year']);
  assert.deepEqual(range('€45.000 per year'), [45000, 45000, 'EUR', 'year']);
});

test('a dot-thousands range is never read as an hourly rate', () => {
  const p = parseCompText('€45.000 - 60.000');
  assert.deepEqual([p.min, p.max, p.period, p.periodInferred], [45000, 60000, 'year', false]);
});

test('an apostrophe is a thousands separator too', () => {
  assert.deepEqual(range('CHF 120’000 - 140’000'), [120000, 140000, 'CHF', 'year']);
});

test('a decimal comma is a decimal point', () => {
  const p = parseCompText('€1.234,56 per month');
  assert.deepEqual([p.min, p.max, p.currency, p.period], [14814.72, 14814.72, 'EUR', 'year']);
  assert.equal(parseCompText('4,5 % of base')?.min, undefined);
});

test('a currency symbol written after the figure still marks it as money', () => {
  assert.deepEqual(range('45.000 € - 60.000 € per annum'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('45,000 € per year'), [45000, 45000, 'EUR', 'year']);
  assert.deepEqual(range('R$ 8.000 - 10.000 per month'), [96000, 120000, 'BRL', 'year']);
});

test('a trailing euro symbol keeps space-grouped ranges intact', () => {
  assert.deepEqual(range('45 000 - 55 000 €'), [45000, 55000, 'EUR', 'year']);
  assert.deepEqual(range('45 000 - 55 000 € brut annuel'), [45000, 55000, 'EUR', 'year']);
  assert.deepEqual(range('1 200 - 1 500 € par mois'), [14400, 18000, 'EUR', 'year']);
});

test('a trailing zł keeps space-grouped ranges intact', () => {
  assert.deepEqual(range('18 000 – 24 000 zł / month'), [216000, 288000, 'PLN', 'year']);
  assert.deepEqual(range('18 000 - 24 000 zł brutto miesięcznie'), [216000, 288000, 'PLN', 'year']);
  assert.deepEqual(range('UoP 18 000 - 24 000 zł / month, B2B 22 000 - 29 000 zł / month'), [216000, 348000, 'PLN', 'year']);
  // A number before an hourly range is not its first digit group.
  assert.deepEqual(range('Level 5 120 - 160 zł/h'), [120, 160, 'PLN', 'hour']);
  assert.deepEqual(range('Level 5 500 - 1000 zł/day'), [130000, 260000, 'PLN', 'year']);
  assert.deepEqual(range('Level 5 500 - 1 000 zł/day'), [130000, 260000, 'PLN', 'year']);
  assert.deepEqual(range('5 500 - 1 000 zł/day'), range('5 500 - 1000 zł/day'));
  assert.deepEqual(range('Level 1 500 - 2 000 zł/day'), [130000, 520000, 'PLN', 'year']);
  assert.deepEqual(range('1 500 - 2 000 zł/day'), [390000, 520000, 'PLN', 'year']);
  // One figure stays one figure, and a sign on each bound still reads as before.
  assert.deepEqual(range('24 000 zł / month'), [288000, 288000, 'PLN', 'year']);
  assert.deepEqual(range('18 000 zł - 24 000 zł / month'), [216000, 288000, 'PLN', 'year']);
});

test('a sign set against the next figure leaves the number before it alone', () => {
  // A postcode, a zone or another figure before the sign is not part of the amount.
  assert.deepEqual(range('Administration Clerk, London, NW10 £22,000 per annum'), [22000, 22000, 'GBP', 'year']);
  assert.deepEqual(range('Leeds LS1 £30,000 - £35,000'), [30000, 35000, 'GBP', 'year']);
  assert.deepEqual(range('Zone 2 €40.000 - €45.000 per year'), [40000, 45000, 'EUR', 'year']);
  assert.equal(parseCompText('A competitive basic salary of £24,000 £8,000 (uncapped) OTE'), null);
  // A sign after the figure, with a space or punctuation after it, still moves in front.
  assert.deepEqual(range('45.000 € 30 Tage Urlaub'), [45000, 45000, 'EUR', 'year']);
  assert.deepEqual(range('45.000€-60.000€ pro Jahr'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('8000 zł - 10000 zł brutto miesięcznie'), [96000, 120000, 'PLN', 'year']);
});

test('the word euro or euros names the currency', () => {
  assert.deepEqual(range('Sueldo 45.000 - 60.000 euros al año'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('Gehalt 45.000 - 60.000 Euro'), [45000, 60000, 'EUR', 'year']);
});

test('a decimal comma with no other notation still converts', () => {
  assert.deepEqual(range('1234,56 euros per month'), [14814.72, 14814.72, 'EUR', 'year']);
});

test('a k suffix still leaves the euros word qualifying the figure', () => {
  assert.deepEqual(range('45k - 60k euros per year'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('45K - 60K euros per year'), [45000, 60000, 'EUR', 'year']);
});

test('an explicit currency symbol wins over a regional euro term', () => {
  assert.deepEqual(range('$150,000 - $180,000 per year; Euro-zone teams'), [150000, 180000, 'USD', 'year']);
});

test('a regional euro term does not make a bare number read as pay', () => {
  assert.equal(parseCompText('Competitive; founded 2015 in euro-zone'), null);
});

test('the euro word qualifies its own figure, not every number in the text', () => {
  assert.deepEqual(range('45k - 60k euros per year (2025-2026 pay band)'), [45000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('45.000 - 60.000 euros per year (2025-2026 pay band)'), [45000, 60000, 'EUR', 'year']);
});

test('a comma-grouped US amount keeps its decimal point', () => {
  assert.deepEqual(range('$1,250.500 per year'), [1250.5, 1250.5, 'USD', 'year']);
  assert.deepEqual(range('$1,234,567.890 per year'), [1234567.89, 1234567.89, 'USD', 'year']);
  assert.equal(normalizeEuropeanAmounts('$1,250.500'), '$1,250.500');
  // The European order still converts: dots are grouping, the comma is decimal.
  assert.equal(normalizeEuropeanAmounts('45.000,00'), '45000.00');
});

test('a sentence-ending period ends the figure', () => {
  assert.deepEqual(range('Salary: euros 60.000.'), [60000, 60000, 'EUR', 'year']);
  assert.deepEqual(range('Salary: 45.000 euros.'), [45000, 45000, 'EUR', 'year']);
  assert.deepEqual(range('Salary: 45.000 €.'), [45000, 45000, 'EUR', 'year']);
  assert.deepEqual(range('Salary: 45.000 - 60.000 euros.'), [45000, 60000, 'EUR', 'year']);
});

test('sentence punctuation does not count as a digit separator', () => {
  assert.deepEqual(range('Annual salary: €45.000,00 - €60.000,00.'), [45000, 60000, 'EUR', 'year']);
  assert.equal(normalizeEuropeanAmounts('€45.000,00 - €60.000,00.'), '€45000.00 - €60000.00.');
  // A comma that closes a sentence is punctuation too, not a following digit group.
  assert.equal(normalizeEuropeanAmounts('€45.000,00 - €60.000,00, before tax'), '€45000.00 - €60000.00, before tax');
  // The US grouping keeps its decimal point when the sentence ends in a period.
  assert.deepEqual(range('$100,000.000 - $120,000.000 per year.'), [100000, 120000, 'USD', 'year']);
});

test('a euro mention outside the salary range qualifies nothing', () => {
  assert.equal(parseCompText('Salary: 45.000 - 60.000 per year. Our teams work across the euro-zone.'), null);
  assert.equal(parseCompText('Competitive; founded 2015 in euro-zone'), null);
});

test('US and Indian groupings are untouched', () => {
  assert.deepEqual(range('$1,250,000 - $1,500,000'), [1250000, 1500000, 'USD', 'year']);
  assert.deepEqual(range('₹12,00,000 - ₹18,00,000 per annum'), [1200000, 1800000, 'INR', 'year']);
  assert.deepEqual(range('$45,000 - $60,000 per year'), [45000, 60000, 'USD', 'year']);
  assert.deepEqual(range('€45,000 - €60,000 per year'), [45000, 60000, 'EUR', 'year']);
});

test('nothing changes for text without the notation', () => {
  assert.deepEqual(range('$30-$35'), [30, 35, 'USD', 'hour']);
  assert.equal(parseCompText('1.5 hours'), null);
  assert.equal(parseCompText('$120,000-$140,000 per year; $30-$35 per hour for training'), null);
  assert.equal(normalizeEuropeanAmounts('no amounts here'), 'no amounts here');
  assert.equal(normalizeEuropeanAmounts('45.000 - 60.000'), '45000 - 60000');
});
