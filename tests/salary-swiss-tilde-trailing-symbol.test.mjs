// A JD salary written with a Swiss apostrophe grouping, a "~" range, a trailing
// € or £, an Indian-grouped ₹ figure, or a currency code the parser did not
// know used to read as no salary, one half of a range, or the wrong magnitude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp } from '../prescore.mjs';
import { parseAmount } from '../providers/_salary-text.mjs';

const figures = (text) => extractJdComp(text).annual.map(({ min, max, currency }) => [min, max, currency]);

test('parseAmount reads an apostrophe as thousands grouping', () => {
  assert.deepEqual(parseAmount('CHF 120’000 - 150’000'), { min: 120000, max: 150000, mid: 135000 });
  assert.deepEqual(parseAmount("120'000"), { min: 120000, max: 120000, mid: 120000 });
  assert.equal(parseAmount("5'12"), null);
});

test('parseAmount reads ~ as a range connector', () => {
  assert.deepEqual(parseAmount('8,000,000 ~ 12,000,000'), { min: 8000000, max: 12000000, mid: 10000000 });
  assert.deepEqual(parseAmount('¥8,000,000〜¥12,000,000'), { min: 8000000, max: 12000000, mid: 10000000 });
});

test('a Swiss apostrophe figure keeps its magnitude', () => {
  assert.deepEqual(figures('We pay CHF 120’000 – 150’000'), [[120000, 150000, 'CHF']]);
  assert.deepEqual(figures("Pay is 120'000 CHF"), [[120000, 120000, 'CHF']]);
});

test('a ~ range is one band', () => {
  assert.deepEqual(figures('¥8,000,000 ~ ¥12,000,000'), [[8000000, 12000000, 'JPY']]);
});

test('a trailing € or £ closes a figure', () => {
  assert.deepEqual(figures('Pay: 60 000 – 80 000 € / an'), [[60000, 80000, 'EUR']]);
  assert.deepEqual(figures('Gehalt: 65.000 € brutto pro Jahr'), [[65000, 65000, 'EUR']]);
  assert.deepEqual(figures('120-150k€'), [[120000, 150000, 'EUR']]);
  assert.deepEqual(figures('45.000 - 55.000 £'), [[45000, 55000, 'GBP']]);
});

test('a symbol on both ends of a band reports it once', () => {
  assert.deepEqual(figures('€60.000 – 80.000 €'), [[60000, 80000, 'EUR']]);
});

test('a trailing € figure with a monthly cadence is still non-annual', () => {
  const comp = extractJdComp('3.500 € pro Monat');
  assert.equal(comp.annual.length, 0);
  assert.ok(comp.nonAnnual);
});

test('₹ with Indian grouping is read as INR', () => {
  assert.deepEqual(figures('₹25,00,000 - ₹35,00,000 per annum'), [[2500000, 3500000, 'INR']]);
  assert.deepEqual(figures('₹ 12,00,000'), [[1200000, 1200000, 'INR']]);
});

test('more currency codes are recognised', () => {
  assert.deepEqual(figures('KRW 60,000,000'), [[60000000, 60000000, 'KRW']]);
  assert.deepEqual(figures('HKD 400,000 - 600,000'), [[400000, 600000, 'HKD']]);
  assert.deepEqual(figures('AED 300,000'), [[300000, 300000, 'AED']]);
});

test('western grouping still reads as before', () => {
  assert.deepEqual(figures('USD 120,000 - 150,000'), [[120000, 150000, 'USD']]);
  assert.deepEqual(figures('$1,200,000'), [[1200000, 1200000, 'USD']]);
  assert.deepEqual(figures('Salary: €60.000 - €80.000 per year'), [[60000, 80000, 'EUR']]);
});
