// Reproduction coverage for Indian lakh/crore/LPA pay notation.
// Run: node --test tests/comp-fields-india-pay.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compFromReport, parseCompText } from '../lib/comp-fields.mjs';

const cases = [
  ['₹18-24 LPA', { min: 1800000, max: 2400000, currency: 'INR', period: 'year' }],
  ['CTC 18 LPA', { min: 1800000, max: 1800000, currency: 'INR', period: 'year' }],
  ['25 LPA', { min: 2500000, max: 2500000, currency: 'INR', period: 'year' }],
  ['INR 18-24 LPA', { min: 1800000, max: 2400000, currency: 'INR', period: 'year' }],
  ['₹1.2 - 1.6 Cr', { min: 12000000, max: 16000000, currency: 'INR', period: 'year' }],
  ['₹1.2 Cr - ₹1.6 Cr', { min: 12000000, max: 16000000, currency: 'INR', period: 'year' }],
  ['18-24 lakhs per annum', { min: 1800000, max: 2400000, currency: 'INR', period: 'year' }],
];

for (const [text, expected] of cases) {
  test(`reproduces Indian pay notation: ${text}`, () => {
    const parsed = parseCompText(text);
    assert.deepEqual(
      { min: parsed?.min ?? null, max: parsed?.max ?? null, currency: parsed?.currency ?? null, period: parsed?.period ?? null },
      expected,
    );
  });
}

test('reproduces ₹18-24 LPA as hourly in Block D', () => {
  const md = '## D) Comp\n\n- Posted range: ₹18-24 LPA.\n';
  assert.deepEqual(
    {
      min: compFromReport(md).fields.comp_min,
      max: compFromReport(md).fields.comp_max,
      currency: compFromReport(md).fields.comp_currency,
      period: compFromReport(md).fields.comp_period,
    },
    { min: 1800000, max: 2400000, currency: 'INR', period: 'year' },
  );
});
