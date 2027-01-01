import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, compensationPeriod, parseAnnualCompensation } from '../providers/_salary-text.mjs';
const mid = (raw) => parseAmount(raw)?.mid ?? null;
test('an annual figure paid monthly keeps its annual period and amount', () => {
  assert.equal(compensationPeriod('$100,000 a year, paid monthly'), 'annual');
  assert.equal(mid('$100,000 a year, paid monthly'), 100000);
  assert.equal(compensationPeriod('£45,000 p.a. paid monthly'), 'annual');
  assert.equal(mid('£45,000 p.a. paid monthly'), 45000);
});
test('a per-year figure with a payroll cadence note parses as annual', () => {
  assert.equal(mid('$60,000 per year, paid monthly'), 60000);
  assert.equal(mid('$52,000 a year, paid weekly'), 52000);
  assert.equal(mid('$45,000 p.a. paid hourly'), 45000);
});
test('paid monthly with no annual marker is still monthly pay', () => {
  assert.equal(compensationPeriod('$4,000 paid monthly'), 'monthly');
  assert.equal(parseAmount('$4,000 paid monthly'), null);
});
test('an explicit monthly rate still beats a weak yearly hint', () => {
  assert.equal(compensationPeriod('£2,500 a month, reviewed twice a year'), 'monthly');
  assert.equal(parseAmount('£2,500 a month'), null);
});
test('a mixed-period range is not made annual by a trailing paid cadence', () => {
  assert.equal(parseAmount('$80,000/yr - $100 paid hourly'), null);
  assert.equal(parseAnnualCompensation('$80,000/yr - $100 paid hourly'), null);
});
test('a review-timing phrase does not beat paid monthly', () => {
  assert.equal(compensationPeriod('$4,000 (reviewed twice a year; paid monthly)'), 'monthly');
  assert.equal(parseAmount('$4,000 (reviewed twice a year; paid monthly)'), null);
  assert.equal(parseAnnualCompensation('$4,000 (reviewed twice a year; paid monthly)'), null);
});
