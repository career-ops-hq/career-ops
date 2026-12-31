// tests/salary-text-range-unit.test.mjs
// parseAmount() lets a unit written on one bound of a range apply to the other
// ("80-90k", "60-80 万"). It did that even when the other bound was already
// written out in full, so "$90,000 - 120k" read as $120,000 to $90,000,000 and
// "6000-1万" as 10,000 to 60,000,000. prescore, salary-gap and the providers
// that read a free-text salary range (Homerun, Zoho Recruit, d.vinci) all go
// through it.
//
// Run:  node --test tests/salary-text-range-unit.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseAmount, parseAnnualCompensation } from '../providers/_salary-text.mjs';
import { extractJdComp } from '../prescore.mjs';

const bounds = (text) => {
  const amount = parseAmount(text);
  return amount && [amount.min, amount.max];
};

test('a bound written out in full keeps its own value', () => {
  for (const [text, min, max] of [
    ['$90,000 - 120k', 90000, 120000],
    ['$90,000 - $120k', 90000, 120000],
    ['$90k - 120,000', 90000, 120000],
    ['€90.000 - 120k', 90000, 120000],
    ['120000 - 150k', 120000, 150000],
    ['$900,000 - 1.2M', 900000, 1200000],
    ['8,00,000 - 12 LPA', 800000, 1200000],
    ['950 - 1.1k', 950, 1100],
    ['6000-1万', 6000, 10000],
    ['8000-1.2万', 8000, 12000],
    // 万 takes a plain decimal only, so it cannot apply to a grouped figure.
    ['6,000-1万', 6000, 10000],
    ['8,000-1.2万', 8000, 12000],
    // The unit makes the bounds no closer here, so the bare bound keeps its value.
    ['0k-120000', 0, 120000],
  ]) {
    assert.deepEqual(bounds(text), [min, max], text);
  }
});

test('a bound with no unit still takes the other bound\'s unit', () => {
  for (const [text, min, max] of [
    ['80-90k', 80000, 90000],
    ['80 - 90k', 80000, 90000],
    ['100k - 150', 100000, 150000],
    ['1.5 - 2k', 1500, 2000],
    ['$1.2 - 1.5M', 1200000, 1500000],
    ['8-12 LPA', 800000, 1200000],
    ['60-80 万', 600000, 800000],
    ['1.5-2万', 15000, 20000],
    ['25k-3万', 25000, 30000],
  ]) {
    assert.deepEqual(bounds(text), [min, max], text);
  }
  // Two magnitudes on one figure are still refused.
  assert.equal(parseAmount('80-90k (in thousands)'), null);
});

test('the providers and prescore read the full bound too', () => {
  assert.deepEqual(parseAnnualCompensation('$90,000 - 120k'), { min: 90000, max: 120000, mid: 105000 });
  assert.deepEqual(
    extractJdComp('Salary: $90,000 - 120k per year').annual.map((f) => [f.min, f.max, f.currency]),
    [[90000, 120000, 'USD']],
  );
  assert.deepEqual(extractJdComp('€40,000 - 55k').annual.map((f) => [f.min, f.max, f.currency]), [[40000, 55000, 'EUR']]);
});
