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
  assert.deepEqual(extractJdComp('annual salary TWD 100,000, 月薪 NT$60,000').annual.map((figure) => figure.min), [100000]);
  const twdFloor = profileFloor({ compensation: { currency: 'TWD', minimum: 'TWD 240,000' } });
  const monthly = scoreComp(extractJdComp('月薪 NT$60,000'), twdFloor);
  assert.equal(monthly.unknown, true);
  assert.doesNotMatch(monthly.evidence, /below/i);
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

test('a parenthesised NT$ figure followed by its cadence is not annual pay', () => {
  for (const text of ['(NT$80,000) monthly', '(NT$ 80,000) per month']) {
    assert.deepEqual(extractJdComp(text).annual, [], text);
  }
  assert.equal(extractJdComp('(NT$1,500,000) per year').annual.length, 1);
});

test('a full-width colon before an NT$ monthly figure is still monthly', () => {
  assert.deepEqual(extractJdComp('月薪：NT$60,000').annual, []);
});

test('a profile floor written as NT$ is a TWD amount', () => {
  const twd = profileFloor({ compensation: { minimum: 'NT$240,000' } });
  assert.equal(twd.value, 240000);
  assert.equal(twd.currency, 'TWD');
  assert.equal(scoreComp(extractJdComp('Salary: NT$1,200,000'), twd).unknown, false);
  assert.equal(scoreComp(extractJdComp('Salary: $200,000'), twd).unknown, true);
});

test('a pay qualifier after a parenthesised NT$ figure keeps the monthly cadence', () => {
  assert.deepEqual(extractJdComp('月薪 (NT$60,000 gross)').annual, []);
  assert.deepEqual(extractJdComp('月薪 (NT$60,000)').annual, []);
});

test('a 萬/万 magnitude NT$ range is read in units of ten thousand', () => {
  const [year] = extractJdComp('年薪 NT$120-150萬').annual;
  assert.deepEqual([year.min, year.max, year.currency], [1200000, 1500000, 'TWD']);
  const [wan] = extractJdComp('年薪 NT$120万-150萬').annual;
  assert.deepEqual([wan.min, wan.max, wan.currency], [1200000, 1500000, 'TWD']);
  // A unit on the top bound alone scales both, the same convention as "80-90k".
  const [sgd] = extractJdComp('年薪 S$12-15萬').annual;
  assert.deepEqual([sgd.min, sgd.max, sgd.currency], [120000, 150000, 'SGD']);
});

test('a fullwidth wave dash still joins a range', () => {
  // 月薪 is monthly: the whole range is one non-annual figure, not an annual one.
  const monthly = extractJdComp('月薪 NT$40,000～NT$55,000');
  assert.deepEqual(monthly.annual, []);
  assert.equal(monthly.nonAnnual.raw, '$40,000～NT$55,000');
  assert.deepEqual(extractJdComp('月薪 ¥30,000～¥40,000').annual, []);
  // An annual USD range over a fullwidth dash stays one closed band.
  const [usd] = extractJdComp('Salary: $120,000 ～ $150,000 per year').annual;
  assert.deepEqual([usd.min, usd.max, usd.currency], [120000, 150000, 'USD']);
});

test('至/到 join a CJK salary range', () => {
  const [range] = extractJdComp('年薪 NT$120萬 至 150萬').annual;
  assert.deepEqual([range.min, range.max, range.currency], [1200000, 1500000, 'TWD']);
});

test('a 萬-magnitude profile floor is read in units of ten thousand', () => {
  const twd = profileFloor({ compensation: { minimum: 'NT$120萬' } });
  assert.equal(twd.value, 1200000);
  assert.equal(twd.currency, 'TWD');
  // A stated 萬 band now compares against the floor instead of reading as 120–150.
  const result = scoreComp(extractJdComp('年薪 NT$120-150萬'), twd);
  assert.equal(result.unknown, false);
  assert.equal(result.score, 5);
});

test('a decimal 萬 magnitude keeps its period as a decimal point', () => {
  // "120.500萬" is 120.5 萬 = 1,205,000. With the unit stripped first, the
  // period read as a thousands separator and the figure came out 1,205,000,000.
  const [one] = extractJdComp('年薪 NT$120.500萬').annual;
  assert.deepEqual([one.min, one.max, one.currency], [1205000, 1205000, 'TWD']);
  const [range] = extractJdComp('年薪 NT$120.500-150.500萬').annual;
  assert.deepEqual([range.min, range.max], [1205000, 1505000]);
  const [short] = extractJdComp('年薪 NT$120.5萬').annual;
  assert.equal(short.min, 1205000);
});

test('a decimal 萬 magnitude in the profile floor is not inflated', () => {
  assert.equal(profileFloor({ compensation: { minimum: 'NT$120.500萬' } }).value, 1205000);
  assert.equal(profileFloor({ compensation: { minimum: 'NT$120.5萬' } }).value, 1205000);
});
