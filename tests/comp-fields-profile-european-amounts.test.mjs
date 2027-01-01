// parseProfileAmount reads European number notation in the profile's compensation. "70,5k"
// was read as 705,000, so the walk-away floor went up tenfold and every posting
// read as below it; "70.000-80.000 €" gave no target at all (#9863).
// Run: node --test tests/comp-fields-profile-european-amounts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseProfileAmount, profileTarget } from '../lib/comp-fields.mjs';

test('a decimal comma in the target range and the minimum is a decimal', () => {
  const { targetMin, targetMax, floor } = profileTarget({ currency: 'EUR', target_range: '70,5k-80k', minimum: '65,5k' });
  assert.deepEqual({ targetMin, targetMax, floor }, { targetMin: 70500, targetMax: 80000, floor: 65500 });
});

test('the decimal comma reads as the decimal point does', () => {
  for (const text of ['70,5k-80k', '70,5-80k', '€70,5k – €80,25k', '70,5 k to 80 k', '1,2M', '65,50k']) {
    assert.deepEqual(parseProfileAmount(text), parseProfileAmount(text.replace(/,/g, '.')), text);
  }
  assert.deepEqual(parseProfileAmount('70,5-80k'), { min: 70500, max: 80000 });
  assert.deepEqual(parseProfileAmount('1,2M'), { min: 1200000, max: 1200000 });
});

test('a grouping comma is still a grouping comma', () => {
  assert.deepEqual(parseProfileAmount('150,000-200,000'), { min: 150000, max: 200000 });
  assert.deepEqual(parseProfileAmount('$1,200,000'), { min: 1200000, max: 1200000 });
  // Indian grouping: two digits, then more groups.
  assert.deepEqual(parseProfileAmount('1,25,000-2,50,000'), { min: 125000, max: 250000 });
  assert.deepEqual(parseProfileAmount('12,50,000'), { min: 1250000, max: 1250000 });
});

test('a range grouped with dots, spaces or apostrophes is a target, not no target', () => {
  const range = { min: 70000, max: 80000 };
  for (const text of ['70.000-80.000', '70.000 € - 80.000 €', '€70.000 – €80.000', '70 000 - 80 000 €', '70\u202f000-80\u202f000', "CHF 70'000-80'000"]) {
    assert.deepEqual(parseProfileAmount(text), range, text);
  }
  assert.deepEqual(parseProfileAmount('65.000 EUR'), { min: 65000, max: 65000 });
  assert.deepEqual(parseProfileAmount('65.000,50 €'), { min: 65000.5, max: 65000.5 });
});

test('a euro sign after each bound keeps the upper bound', () => {
  assert.deepEqual(parseProfileAmount('70k€-80k€'), { min: 70000, max: 80000 });
});

test('three decimals before k or M stay decimals', () => {
  assert.deepEqual(parseProfileAmount('$1.125M'), { min: 1125000, max: 1125000 });
  assert.deepEqual(parseProfileAmount('$1.125M-$1.5M'), { min: 1125000, max: 1500000 });
});

test('the usual US spellings read as before', () => {
  assert.deepEqual(parseProfileAmount('$180K-240K'), { min: 180000, max: 240000 });
  assert.deepEqual(parseProfileAmount('150000-200000'), { min: 150000, max: 200000 });
  assert.deepEqual(parseProfileAmount('$150K-$200K base, 401k'), { min: 150000, max: 200000 });
  assert.deepEqual(parseProfileAmount('$1,250.50'), { min: 1250.5, max: 1250.5 });
});

test('a currency code after each bound does not split the range', () => {
  const range = { min: 70000, max: 80000 };
  for (const text of ['70.000 EUR - 80.000 EUR', 'EUR 70.000 - EUR 80.000', '70000 USD - 80000 USD']) {
    assert.deepEqual(parseProfileAmount(text), range, text);
  }
});

test('three decimals after more than three digits stay decimals', () => {
  assert.deepEqual(parseProfileAmount('$120000.000'), { min: 120000, max: 120000 });
  assert.deepEqual(parseProfileAmount('70.000'), { min: 70000, max: 70000 });
});
