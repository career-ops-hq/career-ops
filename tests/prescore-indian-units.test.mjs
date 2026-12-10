// India's lakh and crore pay notation in prescore.mjs -- the scanner's own
// reading of a posting's stated pay, which the score and the report both use (#8967).
// Run: node --test tests/prescore-indian-units.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { extractJdComp, profileFloor, scoreComp } from '../prescore.mjs';

const bands = (text) => extractJdComp(text).annual.map((f) => [f.min, f.max, f.currency]);

test('a range that repeats the currency on the upper bound is one band', () => {
  assert.deepEqual(bands('Compensation: ₹18 - ₹24 LPA'), [[1800000, 2400000, 'INR']]);
  assert.deepEqual(bands('Compensation: ₹18-24 LPA'), [[1800000, 2400000, 'INR']]);
});

test('crore, lakh, lac and Cr each carry their own multiplier', () => {
  assert.deepEqual(bands('Compensation: ₹1.2 - 1.6 crore per annum'), [[12000000, 16000000, 'INR']]);
  assert.deepEqual(bands('Compensation: ₹1.2 Cr - ₹1.6 Cr'), [[12000000, 16000000, 'INR']]);
  assert.deepEqual(bands('Compensation: 18-24 lakhs per annum'), [[1800000, 2400000, 'INR']]);
  assert.deepEqual(bands('Compensation: 12 Lacs'), [[1200000, 1200000, 'INR']]);
});

test('an annual lakh figure paid monthly stays annual', () => {
  const comp = extractJdComp('Compensation: ₹18 - ₹24 LPA, paid monthly');
  assert.deepEqual(comp.annual.map((f) => [f.min, f.max]), [[1800000, 2400000]]);
  assert.equal(comp.nonAnnual, null);
});

test('the score compares a lakh band with a lakh floor', () => {
  const floor = profileFloor({ compensation: { minimum: '20 LPA' } });
  assert.deepEqual([floor.value, floor.currency], [2000000, 'INR']);
  const above = scoreComp(extractJdComp('Compensation: ₹18 - ₹24 LPA'), floor);
  assert.equal(above.unknown, false);
  assert.ok(above.score > 1, above.evidence);
  const below = scoreComp(extractJdComp('Compensation: ₹12 - ₹15 LPA'), floor);
  assert.equal(below.unknown, false);
  assert.equal(below.score, 1, below.evidence);
});

test('a crore floor reads as crores, not lakhs', () => {
  assert.equal(profileFloor({ compensation: { minimum: '1.2 Cr' } }).value, 12000000);
});
