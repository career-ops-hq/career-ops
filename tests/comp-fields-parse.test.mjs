// Parser and validator edge cases for lib/comp-fields.mjs.
// Run: node --test tests/comp-fields-parse.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeCompFields } from '../lib/comp-fields.mjs';

test('non-scalar comp values are rejected, not coerced', () => {
  const base = { comp_source: 'jd_stated', comp_period: 'year', comp_type: 'base', comp_currency: 'USD' };
  assert.doesNotThrow(() => normalizeCompFields({ ...base, comp_min: { toString: 1 }, comp_max: 150000 }));
  assert.equal(normalizeCompFields({ ...base, comp_min: { toString: 1 }, comp_max: 150000 }).comp_min, null);
  const seq = normalizeCompFields({ ...base, comp_min: [100000, 150000], comp_max: [1] });
  assert.equal(seq.comp_min, null);
  assert.equal(seq.comp_max, null);
  assert.equal(normalizeCompFields({ ...base, comp_min: '$150,000', comp_max: 200000 }).comp_min, 150000);
  assert.equal(normalizeCompFields({ ...base, comp_min: 1, comp_currency: ['USD'] }).comp_currency, null);
  assert.equal(normalizeCompFields({ ...base, comp_min: 1, comp_period: ['year'] }).comp_period, null);
});

import { parseCompText } from '../lib/comp-fields.mjs';

test('the basis named with the range wins over a component word', () => {
  assert.equal(parseCompText('Total compensation range $150K-$190K, including base and equity').type, 'total');
  assert.equal(parseCompText('$150K-$190K base salary plus bonus').type, 'base');
  assert.equal(parseCompText('Base salary $150K-$190K').type, 'base');
});

import { baseShare, normalizeSalary } from '../lib/comp-fields.mjs';

test('baseShare reads the whole percentage, decimals included', () => {
  assert.equal(baseShare('62.50% base, 37.50% variable'), 0.625);
  assert.equal(baseShare('base 62.5%'), 0.625);
  assert.equal(baseShare('60% base / 40% commission'), 0.6);
  const f = { comp_min: 200000, comp_max: 200000, comp_currency: 'USD', comp_period: 'year', comp_type: 'ote', comp_source: 'jd_stated' };
  assert.equal(normalizeSalary(f, { text: '62.50% base' }).min, 125000);
});

test('the period next to the amounts wins over a payment schedule', () => {
  const salary = parseCompText('£60,000-£70,000 per year, paid monthly');
  assert.deepEqual([salary.min, salary.max, salary.period], [60000, 70000, 'year']);
  const monthly = parseCompText('£5,000-£6,000 per month');
  assert.deepEqual([monthly.min, monthly.max], [60000, 72000]);
  const hourly = parseCompText('$30-$35 per hour, paid monthly');
  assert.deepEqual([hourly.min, hourly.max, hourly.period], [30, 35, 'hour']);
});

test('bands stated in different pay units are not combined', () => {
  assert.equal(parseCompText('$120,000-$140,000 per year; $30-$35 per hour for training'), null);
  assert.equal(parseCompText('$5,000-$6,000 per month; $60,000-$72,000 per year'), null);
  const shared = parseCompText('$120,000-$140,000 per year (NY); $110,000-$130,000 (CA)');
  assert.deepEqual([shared.min, shared.max, shared.bands], [110000, 140000, 2]);
});

test('bands in different currencies are not combined', () => {
  assert.equal(parseCompText('USD 100,000-120,000 (US); CAD 140,000-160,000 (Canada)'), null);
  const same = parseCompText('USD 100,000-120,000 (NY); USD 90,000-110,000 (TX)');
  assert.deepEqual([same.min, same.max, same.currency], [90000, 120000, 'USD']);
  const inherited = parseCompText('$100,000-$120,000 (NY); 90,000-110,000 (TX)');
  assert.equal(inherited.currency, 'USD');
});
