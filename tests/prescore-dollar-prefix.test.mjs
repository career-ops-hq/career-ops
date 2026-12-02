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
