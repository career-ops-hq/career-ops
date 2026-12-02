import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, scoreComp, profileFloor } from '../prescore.mjs';

const floor = profileFloor({ compensation: { currency: 'USD', minimum: '$120,000' } });
const currencyOf = (text) => extractJdComp(text).annual.map((figure) => figure.currency);

test('a country letter glued to the dollar sign names that dollar', () => {
  assert.deepEqual(currencyOf('Salary: A$140,000'), ['AUD']);
  assert.deepEqual(currencyOf('Salary: AU$140,000'), ['AUD']);
  assert.ok(currencyOf('C$140,000 - C$160,000').every((code) => code === 'CAD'));
  assert.deepEqual(currencyOf('CA$ 200,000'), ['CAD']);
  assert.deepEqual(currencyOf('NZ$140,000'), ['NZD']);
  assert.deepEqual(currencyOf('S$150,000'), ['SGD']);
});

test('a plain, US-prefixed or article-separated dollar stays USD', () => {
  assert.deepEqual(currencyOf('$140,000'), ['USD']);
  assert.deepEqual(currencyOf('US$140,000'), ['USD']);
  assert.deepEqual(currencyOf('pays a $140,000 salary'), ['USD']);
  assert.deepEqual(currencyOf('Pay: C $140,000'), ['USD']);
  assert.deepEqual([...new Set(currencyOf('A$140,000 USD'))], ['USD']);
  assert.deepEqual([...new Set(currencyOf('C$140,000 EUR'))], ['EUR']);
});

test('a foreign-dollar posting is unknown against a USD floor, not a match', () => {
  for (const text of ['A$140,000', 'C$140,000 - C$160,000', 'NZ$140,000']) {
    const result = scoreComp(extractJdComp(text), floor);
    assert.equal(result.unknown, true, text);
    assert.match(result.evidence, /not in the profile currency/, text);
  }
  assert.equal(scoreComp(extractJdComp('$140,000'), floor).unknown, false);
});

test('an ISO code written before the glued prefix stays the currency', () => {
  assert.deepEqual(currencyOf('USD A$140,000'), ['USD']);
  assert.deepEqual(currencyOf('Salary: EUR C$140,000'), ['EUR']);
  assert.deepEqual(currencyOf('usd nz$140,000'), ['USD']);
  assert.deepEqual(currencyOf('Salary: A$140,000'), ['AUD']);
});

test('a glued country prefix does not hide an open lower bound', () => {
  for (const text of ['from $120,000', 'from C$120,000', 'from CAD 120,000']) {
    const [figure] = extractJdComp(text).annual;
    assert.equal(figure.open, true, text);
  }
});

test('a range whose second bound repeats the dollar prefix stays closed', () => {
  const closed = extractJdComp('from US$120,000 to US$150,000').annual;
  assert.equal(closed.length, 1);
  assert.deepEqual([closed[0].min, closed[0].max, closed[0].open, closed[0].currency], [120000, 150000, false, 'USD']);
  const high = profileFloor({ compensation: { currency: 'USD', minimum: '$160,000' } });
  const result = scoreComp(extractJdComp('from US$120,000 to US$150,000'), high);
  assert.equal(result.unknown, false);
  assert.equal(result.score, 1);
  const cad = extractJdComp('from C$120,000 to C$150,000').annual;
  assert.deepEqual([cad.length, cad[0].max, cad[0].open, cad[0].currency], [1, 150000, false, 'CAD']);
});

test('a standalone "from" amount with a dollar prefix stays open', () => {
  const [figure] = extractJdComp('from US$120,000').annual;
  assert.equal(figure.open, true);
  assert.equal(extractJdComp('from C$120,000').annual[0].open, true);
  assert.equal(extractJdComp('from US$120,000 to a $150,000 bonus pool').annual.length, 2);
});

test('a range is not merged across lines, mixed currencies or a cadence', () => {
  const lines = extractJdComp('from US$120,000\nto US$150,000').annual;
  assert.deepEqual(lines.map((figure) => figure.min), [120000, 150000]);
  const mixed = extractJdComp('A$120,000 - C$150,000').annual;
  assert.deepEqual(mixed.map((figure) => [figure.max, figure.currency]), [[120000, 'AUD'], [150000, 'CAD']]);
  assert.equal(extractJdComp('A$120,000 to C$150,000').annual.length, 2);
  assert.equal(extractJdComp('C$120,000 to CA$150,000').annual.length, 1);
  const monthly = extractJdComp('Monthly salary: US$12,000 to US$15,000 per month');
  assert.equal(monthly.annual.length, 0);
  assert.ok(monthly.nonAnnual);
});

test('an explicit ISO code decides whether a range merges', () => {
  assert.equal(extractJdComp('EUR $120,000 to US$150,000').annual.length, 2);
  assert.ok(extractJdComp('from US$120,000 to US$150,000 EUR').annual.length >= 2);
  assert.equal(extractJdComp('USD C$120,000 to C$150,000').annual.length, 2);
  assert.equal(extractJdComp('CAD C$120,000 to CA$150,000').annual.length, 1);
  assert.equal(extractJdComp('C$120,000 to CA$150,000').annual.length, 1);
});

test('an ISO code on another line does not decide whether a range merges', () => {
  assert.equal(extractJdComp('EUR\nfrom US$120,000 to US$150,000').annual.length, 1);
  assert.deepEqual(extractJdComp('from C$120,000 to C$150,000\nUSD').annual.map((f) => f.currency), ['CAD']);
});

test('a no-break or thin space before an ISO code still counts as the same line', () => {
  assert.equal(extractJdComp('EUR\u00a0C$120,000 to C$150,000').annual.length, 2);
  assert.equal(extractJdComp('EUR\u202f$120,000 to US$150,000').annual.length, 2);
  assert.equal(extractJdComp('from C$120,000 to C$150,000\u00a0EUR').annual.length, 3);
});
