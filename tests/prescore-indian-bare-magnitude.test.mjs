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

test('the quantity lookahead stops at the end of the line', () => {
  // "Role: Backend Engineer" on the next line is a requirement, not a count of
  // what the figure measures, so the salary on the line above stays pay.
  assert.deepEqual(figures('CTC: 12 LPA\nRole: Backend Engineer'), [[1200000, 1200000, 'INR']]);
});

test('LPA is pay whatever word follows it', () => {
  // "LPA" already says per annum; "role" after it is not a quantity.
  assert.deepEqual(figures('12 LPA role'), [[1200000, 1200000, 'INR']]);
});

test('a revision written with a glued country dollar is pay, not funding', () => {
  const usd = (text) => extractJdComp(text).annual.map((f) => [f.min, f.max, f.currency, f.nonSalary]);
  assert.deepEqual(usd('Base salary raised to US$90,000'), [[90000, 90000, 'USD', false]]);
  assert.deepEqual(usd('Salary raised to US$90,000'), [[90000, 90000, 'USD', false]]);
  assert.deepEqual(usd('Base salary raised from US$80,000 to US$90,000'), [[80000, 90000, 'USD', false]]);
  // A subject keeps it a funding round.
  assert.deepEqual(usd('We raised US$90,000'), [[90000, 90000, 'USD', true]]);
});
