import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAmount } from '../providers/_salary-text.mjs';

test('salary parsing rejects partial numbers after separator normalization', () => {
  for (const amount of ['84.50.00 USD', '50,25,10 EUR', '$80,000–$90.50.00', '年薪 84.50.00 CNY']) {
    assert.equal(parseAmount(amount), null, amount);
  }
});

test('salary parsing still accepts grouped values with decimal fractions', () => {
  assert.equal(parseAmount('$84,500.25')?.mid, 84500.25);
  assert.equal(parseAmount('€84.500,25')?.mid, 84500.25);
  assert.equal(parseAmount('年薪 84,500.25 CNY')?.mid, 84500.25);
});
