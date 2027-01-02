// A component word labels an amount only when it is not part of a role title,
// and a repeated ISO code does not hide the range Block D quotes.
// Run: node --test tests/comp-fields-pay-labels.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText, withoutUnstatedPeriod } from '../lib/comp-fields.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

test('a role title does not mark the hourly range as a bonus', () => {
  for (const title of ['Stock clerk:', 'Relocation specialist', 'Equity research analyst', 'Stock room associate:']) {
    assert.deepEqual(range(`${title} $20 - $25 per hour`), [20, 25, 'USD', 'hour'], title);
  }
});

test('a labelled bonus range is still left out', () => {
  assert.deepEqual(range('$5 - $10 bonus per hour, $20 - $25 per hour'), [20, 25, 'USD', 'hour']);
  assert.equal(parseCompText('Stock award for clerks: $5 - $10 per hour'), null);
});

test('Block D keeps the period of a range that repeats its ISO code', () => {
  const fields = { comp_period: 'hour', comp_min: 30, comp_max: 35 };
  const md = '## D) Comp\n\nJD salary: 30 USD - 35 USD per hour.\n\n## E) Next\n';
  assert.equal(withoutUnstatedPeriod(fields, '30 USD - 35 USD', md).comp_period, 'hour');
  const other = md.replace('30 USD - 35 USD', '40 USD - 45 USD');
  assert.equal(withoutUnstatedPeriod(fields, '30 USD - 35 USD', other).comp_period, null);
});

test('Block D in another currency does not keep the stored period', () => {
  const fields = { comp_period: 'hour', comp_min: 30, comp_max: 35, comp_currency: 'USD' };
  const md = '## D) Comp\n\nJD salary: 30 EUR - 35 EUR per hour.\n\n## E) Next\n';
  assert.equal(withoutUnstatedPeriod(fields, '30 USD - 35 USD', md).comp_period, null);
  const same = md.replaceAll('EUR', 'USD');
  assert.equal(withoutUnstatedPeriod(fields, '30 USD - 35 USD', same).comp_period, 'hour');
});
