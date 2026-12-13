import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp } from '../prescore.mjs';

const figures = (text) => extractJdComp(text).annual.map((f) => [f.min, f.max, f.currency]);

test('a bare lakh or crore figure followed by a quantity noun is not pay', () => {
  for (const text of ['15 lakh users signed up', '10 crore downloads', '2 lakh installs last month']) {
    assert.deepEqual(figures(text), [], text);
  }
});

test('a bare lakh figure with nothing after it is still pay', () => {
  // The unit reader takes this one (tests/prescore-indian-units.test.mjs).
  assert.deepEqual(figures('Compensation: 12 Lacs'), [[1200000, 1200000, 'INR']]);
});

test('a currency or an annual marker keeps a lakh figure pay', () => {
  assert.deepEqual(figures('₹15 lakh'), [[1500000, 1500000, 'INR']]);
  assert.deepEqual(figures('18 lakh per annum'), [[1800000, 1800000, 'INR']]);
  assert.deepEqual(figures('₹15 lakh for 20 users'), [[1500000, 1500000, 'INR']]);
});
