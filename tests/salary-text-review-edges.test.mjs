import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnnualCompensation, compensationPeriod } from '../providers/_salary-text.mjs';

const mid = (raw) => parseAnnualCompensation(raw)?.mid ?? null;

test('a net annual amount is not read as gross annual pay', () => {
  assert.equal(mid('65.000 EUR netto pro Jahr'), null);
  assert.equal(mid('65.000 EUR brutto pro Jahr'), 65000);
});
test('a lowercase local currency marker is still a marker', () => {
  assert.equal(mid('ft 800 000'), 800000);
  assert.equal(mid('Ft 800 000'), 800000);
});
test('an annual review phrase does not turn a monthly figure into annual pay', () => {
  assert.equal(compensationPeriod('Monthly salary: €12,000 • révision annuelle'), 'monthly');
  assert.equal(mid('Monthly salary: €12,000 • révision annuelle'), null);
  assert.equal(compensationPeriod('€5,000 per month, annual review'), 'monthly');
  assert.equal(mid('€60,000 per year • révision annuelle'), 60000);
});
test('orario alone is a schedule note, not an hourly rate', () => {
  assert.equal(mid('€60.000 p.a. (orario flessibile)'), 60000);
  assert.equal(compensationPeriod("€25 all'ora"), 'hourly');
  assert.equal(compensationPeriod('€25 / ora'), 'hourly');
  assert.equal(compensationPeriod('€25 paga oraria'), 'hourly');
});
