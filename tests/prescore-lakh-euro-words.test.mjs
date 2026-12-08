import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, scoreComp, profileFloor } from '../prescore.mjs';

const figures = (text) => extractJdComp(text).annual.map((f) => [f.min, f.max, f.currency]);

test('lakh and crore with an Indian currency marker are annual INR figures', () => {
  assert.deepEqual(figures('Rs. 18 lakh'), [[1_800_000, 1_800_000, 'INR']]);
  assert.deepEqual(figures('₹ 18 lakhs'), [[1_800_000, 1_800_000, 'INR']]);
  assert.deepEqual(figures('₹12-15 lakhs'), [[1_200_000, 1_500_000, 'INR']]);
  assert.deepEqual(figures('INR 1.8 Cr'), [[18_000_000, 18_000_000, 'INR']]);
});

test('lakh with an annual marker needs no currency symbol', () => {
  assert.deepEqual(figures('18 lakh per annum'), [[1_800_000, 1_800_000, 'INR']]);
  assert.deepEqual(figures('12 - 15 Lacs p.a.'), [[1_200_000, 1_500_000, 'INR']]);
});

test('lakh and crore without a currency or an annual marker are not pay', () => {
  for (const text of ['15 lakh users signed up', '10 crore downloads', 'Budget: 5 lakh']) {
    assert.deepEqual(figures(text), [], text);
  }
});

test('a lakh monthly rate is a non-annual rate, not an annual figure', () => {
  const comp = extractJdComp('₹1.5 lakh per month');
  assert.deepEqual(comp.annual, []);
  assert.ok(comp.nonAnnual);
});

test('an LPA figure with a rupee sign is one figure, not 18 rupees plus 18 lakh', () => {
  assert.deepEqual(figures('CTC: ₹18 LPA'), [[1_800_000, 1_800_000, 'INR']]);
  assert.deepEqual(figures('₹12 LPA - ₹15 LPA'), [[1_200_000, 1_200_000, 'INR'], [1_500_000, 1_500_000, 'INR']]);
  assert.deepEqual(figures('INR 20-30 LPA'), [[2_000_000, 3_000_000, 'INR']]);
});

test('"euros" after a figure names the currency', () => {
  assert.deepEqual(figures('Salary range 80k - 100k euros'), [[80_000, 100_000, 'EUR']]);
  assert.deepEqual(figures('Salary 80,000 euros per year'), [[80_000, 80_000, 'EUR']]);
  assert.deepEqual(figures('60k Euro gross per year'), [[60_000, 60_000, 'EUR']]);
});

test('euros per month is a non-annual rate', () => {
  const comp = extractJdComp('80k euros per month');
  assert.deepEqual(comp.annual, []);
  assert.ok(comp.nonAnnual);
});

test('a lakh posting is scored against an INR floor', () => {
  const floor = profileFloor({ compensation: { minimum: '15 LPA' } });
  assert.equal(scoreComp(extractJdComp('₹18 lakhs'), floor).score, 5);
  assert.equal(scoreComp(extractJdComp('₹10-12 lakhs'), floor).score, 1);
});

test('a euro-word posting is scored against a EUR floor', () => {
  const floor = profileFloor({ compensation: { minimum: '70000 EUR' } });
  assert.equal(scoreComp(extractJdComp('80k - 100k euros'), floor).score, 5);
  assert.equal(scoreComp(extractJdComp('40k - 50k euros'), floor).score, 1);
});
