import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, scoreComp, profileFloor } from '../prescore.mjs';

const floor = profileFloor({ compensation: { currency: 'USD', minimum: '$120,000' } });
const currencyOf = (text) => extractJdComp(text).annual.map((figure) => figure.currency);

test('NT$ names the Taiwan dollar, not the US one', () => {
  assert.deepEqual(currencyOf('Salary: NT$1,200,000'), ['TWD']);
  assert.ok(currencyOf('NT$1,200,000 - NT$1,800,000').every((code) => code === 'TWD'));
});

test('a monthly NT$ figure is not an annual one', () => {
  assert.deepEqual(extractJdComp('月薪 NT$60,000').annual, []);
  assert.equal(scoreComp(extractJdComp('月薪 NT$60,000'), profileFloor({ compensation: { currency: 'TWD', minimum: 'NT$240,000' } })).unknown, true);
});

test('a bare TWD ISO code is read', () => {
  assert.deepEqual(currencyOf('Annual salary TWD 1,200,000'), ['TWD']);
  assert.deepEqual(currencyOf('1,200,000 TWD'), ['TWD']);
});

test('a Taiwan-dollar posting is unknown against a USD floor, not a match', () => {
  for (const text of ['NT$1,200,000', 'NT$1,200,000 - NT$1,800,000', 'TWD 1,200,000']) {
    const result = scoreComp(extractJdComp(text), floor);
    assert.equal(result.unknown, true, text);
    assert.match(result.evidence, /not in the profile currency/, text);
  }
});

test('a range whose second bound repeats NT$ stays closed', () => {
  const closed = extractJdComp('from NT$1,200,000 to NT$1,800,000').annual;
  assert.equal(closed.length, 1);
  assert.deepEqual([closed[0].min, closed[0].max, closed[0].open, closed[0].currency], [1200000, 1800000, false, 'TWD']);
});
