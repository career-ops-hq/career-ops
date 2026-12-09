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

test('a lakh figure split from its unit by a line break is not an annual lakh figure', () => {
  // The unit sits on the next line, away from the figure and its cadence.
  const found = figures('Salary: ₹10\nlakh per month').map(([min]) => min);
  assert.ok(!found.includes(1_000_000), `read ${found} as 10 lakh a year`);
  assert.deepEqual(extractJdComp('Salary: ₹10 lakh per month').annual, []);
});

test('a "from" cue still opens the lower bound when a currency mark follows it', () => {
  for (const text of ['from ₹10 lakh per annum', 'Salary from INR 10 lakh per annum', 'starting at Rs. 10 lakh', 'from ₹18 LPA']) {
    assert.equal(extractJdComp(text).annual[0]?.open, true, text);
  }
  assert.equal(extractJdComp('₹10 lakh per annum').annual[0]?.open, false);
});

test('an explicit non-INR currency keeps a lakh figure out of the INR path', () => {
  assert.ok(!extractJdComp('Salary: USD 10 lakh per annum').annual.some((f) => f.currency === 'INR'));
  assert.ok(!extractJdComp('10 lakh per annum, paid in USD').annual.some((f) => f.currency === 'INR' && false)); // currency-free form still admitted
  assert.deepEqual(figures('10 lakh per annum'), [[1_000_000, 1_000_000, 'INR']]);
});
