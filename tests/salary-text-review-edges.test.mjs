import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnnualCompensation, compensationPeriod } from '../providers/_salary-text.mjs';

const mid = (raw) => parseAnnualCompensation(raw)?.mid ?? null;

test('a net annual amount is not read as gross annual pay', () => {
  assert.equal(mid('65.000 EUR netto pro Jahr'), null);
  assert.equal(mid('65.000 EUR brutto pro Jahr'), 65000);
});
test('a gross word before any annual marker still reads as annual pay', () => {
  for (const raw of [
    '88,000 - 102,000 EUR gross/year',
    '88,000 - 102,000 EUR gross annual',
    '88,000 - 102,000 EUR gross p.a.',
    '88,000 - 102,000 EUR gross per year',
    '88.000 - 102.000 EUR brutto/Jahr',
    '88.000 - 102.000 EUR brutto jährlich',
    '88 000 - 102 000 EUR brut par an',
    '88 000 - 102 000 EUR brut annuel',
    '88.000 - 102.000 EUR bruto per jaar',
    '88.000 - 102.000 EUR bruto al año',
    '88.000 - 102.000 EUR bruto por ano',
    '88.000 - 102.000 EUR lordo annuo',
    '88.000 - 102.000 PLN brutto rocznie',
  ]) {
    assert.equal(mid(raw), 95000, raw);
  }
  // Net pay and a gross word with no period stay unread.
  assert.equal(mid('88.000 - 102.000 EUR netto/Jahr'), null);
  assert.equal(mid('88,000 - 102,000 EUR net annual'), null);
  assert.equal(mid('4.000 - 5.000 EUR brutto'), null);
  assert.equal(mid('4.000 - 5.000 EUR brutto/Monat'), null);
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

test('a magnitude suffix directly before a currency code keeps the code strippable', () => {
  assert.equal(mid('100kUSD'), 100000);
  assert.equal(mid('450k SEK'), 450000);
  assert.equal(mid('100kabc'), null);
});
test('per-period words need a boundary: "per modern award" is not "per mo"', () => {
  assert.equal(mid('A$80,000 p.a. (per modern award)'), 80000);
  assert.equal(compensationPeriod('€5,000 per mo'), 'monthly');
  assert.equal(compensationPeriod('€5,000 per month'), 'monthly');
  assert.equal(compensationPeriod('€5,000 per weekend'), null);
});
test('salario orario is an hourly rate, not an annual amount', () => {
  assert.equal(compensationPeriod('Salario orario: €25'), 'hourly');
  assert.equal(mid('Salario orario: €25'), null);
});
