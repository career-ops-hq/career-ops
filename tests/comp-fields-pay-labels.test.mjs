// A component word labels an amount only when it is not part of a role title.
// Run: node --test tests/comp-fields-pay-labels.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';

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
