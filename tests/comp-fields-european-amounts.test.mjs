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
