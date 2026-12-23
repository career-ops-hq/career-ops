// tests/comp-fields-401k-figure.test.mjs: "$401K" is a pay figure, "401k" the
// retirement plan.
//
// parseCompText() takes "401(k)" out of the text before it reads any figure.
// It took "$401K" out too, so "$250K - $401K" read as a single $250,000 figure
// and the top of the band was lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCompText } from '../lib/comp-fields.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

test('a 401K figure that is a bound of a range is pay', () => {
  for (const text of ['$250K - $401K', '$ 250k to $ 401k per year', '$250K - $401K plus 401(k) match',
    '$250K - 401K', '$250-401K', '250K - 401K USD', 'USD 250K - USD 401K', '$250K/yr - $401K/yr', '$250K - $401K, plus equity', '$250K - $401K with 20% bonus', '$250K - $401K (20% bonus)',
    '$250K – $401K benefits', '$250K - $401K\nBenefits: medical, dental']) {
    assert.deepEqual(range(text), [250000, 401000, 'USD', 'year'], text);
  }
  assert.deepEqual(range('CA$250K - CA$401K'), [250000, 401000, 'CAD', 'year']);
  assert.deepEqual(range('$250.55K - $401K'), [250550, 401000, 'USD', 'year']);
  assert.deepEqual(range('$401K - $520.25K'), [401000, 520250, 'USD', 'year']);
  assert.deepEqual(range('$401K - $520K'), [401000, 520000, 'USD', 'year']);
  assert.deepEqual(range('401K - 520K USD'), [401000, 520000, 'USD', 'year']);
  assert.deepEqual(range('£250K - £401K'), [250000, 401000, 'GBP', 'year']);
  assert.deepEqual(range('250K€ - 401K€'), [250000, 401000, 'EUR', 'year']);
});

test('the retirement plan is still not a figure', () => {
  for (const plan of ['401(k)', '401k', '401 (k)', '401K plan', '(401k)', '$401k', '$401k match', '$401(k) contribution',
    '$401k savings plan', '$401k with 4% match', '$401k (4% match)', '401k - 4% match', '401k - $5,000 a year']) {
    assert.equal(parseCompText(`Health, dental and ${plan.replace(/ - .*/, '')}`), null, plan);
    if (plan.includes('$5,000')) continue;
    assert.deepEqual(range(`$150,000 - $180,000, ${plan}`), [150000, 180000, 'USD', 'year'], plan);
    assert.deepEqual(range(`$150,000 plus ${plan}`), [150000, 150000, 'USD', 'year'], plan);
    assert.deepEqual(range(`$250K and ${plan}`), [250000, 250000, 'USD', 'year'], plan);
  }
  assert.deepEqual(range('$65/hour, $401k'), [65, 65, 'USD', 'hour']);
});

test('a dash that starts a list of benefits is not a range', () => {
  for (const text of ['$150K - 401k', '$150,000 - 401k - dental', '$150,000 - $401k', '$150K - $401k match',
    '$150,000 - 401k $500 stipend', '$150K - $401k with 4% match',
    '$150K - $401k (4.5% match)', '$150K - $401k with a 4% match']) {
    assert.deepEqual(range(text), [150000, 150000, 'USD', 'year'], text);
  }
  for (const text of ['$210,000 - 401k / dental / PTO', '$210,000 - 401k/dental/PTO', '$210,000 - 401k.', '$210,000 - 401k\n- dental']) {
    assert.deepEqual(range(text), [210000, 210000, 'USD', 'year'], text);
  }
  assert.deepEqual(range('$250K - 401k, dental'), [250000, 250000, 'USD', 'year']);
  assert.deepEqual(range(`$250K - 401k${' '.repeat(60)}dental`), [250000, 250000, 'USD', 'year']);
  assert.equal(parseCompText(`401k - 520k${' '.repeat(60)}dental`)?.min, 520000);
  assert.deepEqual(range('$250K - 401k match'), [250000, 250000, 'USD', 'year']);
  assert.deepEqual(range('$250K - $401k w/ match'), [250000, 250000, 'USD', 'year']);
  assert.deepEqual(range('$250K - 401k\n- dental\n- PTO'), [250000, 250000, 'USD', 'year']);
});

test('a range the parser cannot read is read by its other figure', () => {
  // "up to" is said of the 401K, so it makes no maximum of the $250K.
  const p = parseCompText('$250K up to $401K');
  assert.deepEqual([p.min, p.max, p.upTo], [250000, 250000, false]);
  assert.equal(parseCompText('₽250K - ₽401K').max, 250000);
  assert.equal(parseCompText('$250.55K - usd 401K').max, 250550);
  assert.equal(parseCompText('$401K - usd 520.25K').min, 520250);
});

test('a 401K band in another currency or period than the next one rejects both', () => {
  assert.equal(parseCompText('USD 250K - USD 401K (US); CAD 300K - CAD 500K (Canada)'), null);
  assert.equal(parseCompText('$250K - $401K per year; $100 - $150 per hour'), null);
});

test('a second band beside the 401K one is kept', () => {
  const p = parseCompText('$250K - $401K in one city, $300K - $600K in another');
  assert.deepEqual([p.min, p.max, p.bands], [250000, 600000, 2]);
});

test('an amount paid into the plan is not the other bound', () => {
  for (const text of ['We contribute $300 to 401k. Salary not stated', 'Employer adds $250 to 401k per year', '401k - $500',
    '$401k - $500 wellness', '401k - 600/person', 'Benefits: 401k - $750 a year for learning']) {
    assert.notEqual(parseCompText(text)?.max, 401000, text);
    assert.notEqual(parseCompText(text)?.min, 401000, text);
  }
});
