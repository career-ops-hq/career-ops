// India's lakh and crore pay notation in prescore.mjs -- the scanner's own
// reading of a posting's stated pay, which the score and the report both use (#8967).
// Run: node --test tests/prescore-indian-units.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { extractJdComp, profileFloor, scoreComp } from '../prescore.mjs';
import { compensationPeriod } from '../providers/_salary-text.mjs';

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

test('each bound keeps its own unit in a lakh-to-crore range', () => {
  assert.deepEqual(bands('Compensation: ₹80 lakh - ₹1.2 crore'), [[8000000, 12000000, 'INR']]);
});

test('a floor written as a band is the bottom of that band', () => {
  const floor = profileFloor({ compensation: { minimum: '18-24 LPA' } });
  assert.deepEqual([floor.value, floor.currency], [1800000, 'INR']);
  const scored = scoreComp(extractJdComp('Compensation: ₹18 - ₹22 LPA'), floor);
  assert.equal(scored.unknown, false);
  assert.ok(scored.score > 1, scored.evidence);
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

test('a lakh figure on a monthly cadence is not annual pay', () => {
  const comp = extractJdComp('Salary: ₹6 lakh per month');
  assert.deepEqual(comp.annual, []);
  assert.equal(comp.nonAnnual.raw, '₹6 lakh');
  const floor = profileFloor({ compensation: { minimum: '20 LPA' } });
  assert.equal(scoreComp(comp, floor).unknown, true);
});

test('pcm after a lakh or crore figure names monthly pay', () => {
  const floor = profileFloor({ compensation: { minimum: '10 LPA' } });
  for (const [text, raw] of [
    ['Salary: ₹6 lakh pcm', '₹6 lakh'],
    ['INR 6-8 lakhs pcm', 'INR 6-8 lakhs'],
    ['Rs. 6lac p.c.m.', 'Rs. 6lac'],
    ['₹6 lac pcm', '₹6 lac'],
    ['₹6 LAC pcm', '₹6 LAC'],
    ['₹6 lakh INR pcm', '₹6 lakh'],
    ['₹0.5 crore per calendar month', '₹0.5 crore'],
    ['6 lakh pcm', '6 lakh'],
    ['₹80 lakh - ₹1.2 Cr pcm', '₹80 lakh - ₹1.2 Cr'],
  ]) {
    assert.equal(compensationPeriod(text), 'monthly', text);
    const comp = extractJdComp(text);
    assert.deepEqual(comp.annual, [], text);
    assert.equal(comp.nonAnnual?.raw, raw, text);
    assert.equal(scoreComp(comp, floor).unknown, true, text);
  }
  assert.equal(compensationPeriod('6 lakh users, PCM Engineer'), null);
  assert.deepEqual(bands('Compensation: ₹18-24 LPA, paid pcm'), [[1800000, 2400000, 'INR']]);
  assert.deepEqual(bands('Compensation: ₹18-24 LPA pcm'), [[1800000, 2400000, 'INR']]);
});

test('a lakh or crore profile floor stated as pcm stays unreadable', () => {
  for (const minimum of ['6 lakh pcm', '₹6lakh pcm', '6-8 lakh pcm', 'INR 0.5 crore p.c.m.']) {
    assert.equal(profileFloor({ compensation: { minimum } }).value, null, minimum);
  }
  assert.equal(profileFloor({ compensation: { minimum: '18 LPA, paid pcm' } }).value, 1800000);
  // An LPA figure is annual, whatever monthly installment follows it.
  assert.equal(profileFloor({ compensation: { minimum: '18 LPA • paid ₹1.5 lakh pcm' } }).value, 1800000);
  assert.equal(profileFloor({ compensation: { minimum: '18 LPA • paid ₹1.5 lakh per month' } }).value, 1800000);
});

test('a monthly lakh floor is unreadable, while annual lakh floors keep their value', () => {
  const monthly = profileFloor({ compensation: { minimum: '6 lakh per month', currency: 'INR' } });
  assert.equal(monthly.value, null);
  assert.equal(monthly.raw, '6 lakh per month');
  assert.equal(profileFloor({ compensation: { minimum: '6-8 lakh per month', currency: 'INR' } }).value, null);
  assert.equal(profileFloor({ compensation: { minimum: '6 lakh', currency: 'INR' } }).value, 600000);
  assert.equal(profileFloor({ compensation: { minimum: '18-24 LPA', currency: 'INR' } }).value, 1800000);
});

test('an attached lakh unit is on the monthly cadence too', () => {
  assert.equal(profileFloor({ compensation: { minimum: '6lakh per month', currency: 'INR' } }).value, null);
  assert.equal(profileFloor({ compensation: { minimum: '6lakh', currency: 'INR' } }).value, 600000);
});

test('an annual floor keeps its value when a note describes the payroll', () => {
  assert.equal(profileFloor({ compensation: { minimum: '6 lakh per annum (paid monthly)', currency: 'INR' } }).value, 600000);
  const scored = scoreComp(extractJdComp('Compensation: ₹18 - ₹24 LPA'), profileFloor({ compensation: { minimum: '6 lakh per annum (paid monthly)' } }));
  assert.deepEqual([scored.score, scored.unknown], [5, false], scored.evidence);
});

test('a floor with the currency on both bounds reads the lower one', () => {
  const floor = profileFloor({ compensation: { minimum: '₹18 - ₹24 LPA', currency: 'INR' } });
  assert.deepEqual([floor.value, floor.currency], [1800000, 'INR']);
  const above = scoreComp(extractJdComp('Compensation: ₹18 - ₹22 LPA'), floor);
  assert.deepEqual([above.score, above.unknown], [5, false], above.evidence);
  const below = scoreComp(extractJdComp('Compensation: ₹12 - ₹15 LPA'), floor);
  assert.deepEqual([below.score, below.unknown], [1, false], below.evidence);
});

// CodeRabbit on #8992: "yen" was missing from the currency words a scale figure
// can state for itself, so "2 lakh yen" fell back to the scale word's rupee
// default and compared a JPY figure with an INR floor.
test('a lakh figure in yen is yen, not rupees', () => {
  assert.deepEqual(bands('Compensation: 2 lakh yen per year'), [[200000, 200000, 'JPY']]);
  assert.deepEqual(bands('Compensation: 2 lakh dollars per year'), [[200000, 200000, 'USD']]);
  assert.deepEqual(bands('Compensation: 2 lakh JPY per year'), [[200000, 200000, 'JPY']]);
});

// CodeRabbit on #8992: the count-noun guard dropped every figure a noun follows,
// so a role title after the pay made the posting's salary disappear. A figure
// that states its own pay is not a count.
test('a role title after the figure does not drop the pay', () => {
  assert.deepEqual(bands('Salary: 24 LPA Customer Success Manager'), [[2400000, 2400000, 'INR']]);
  assert.deepEqual(bands('Salary: ₹24 lakh client-facing role'), [[2400000, 2400000, 'INR']]);
  // A bare magnitude that counts things is still not pay.
  assert.deepEqual(bands('Salary: 50 lakh users'), []);
  assert.deepEqual(bands('We serve 12 crore customers'), []);
});
