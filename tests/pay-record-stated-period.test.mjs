import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCompText } from '../lib/comp-fields.mjs';
import { payRecord, periodOriginal } from '../lib/pay-record.mjs';

function record(text) {
  const p = parseCompText(text);
  assert.ok(p, `parses: ${text}`);
  return payRecord({
    comp_min: p.min, comp_max: p.max, comp_currency: p.currency,
    comp_period: p.period, comp_type: p.type, comp_source: 'jd_stated',
  }, { text });
}

test('a payroll or schedule word after the figure does not become its period', () => {
  for (const [text, min, period] of [
    ['£19,000 per year, paid monthly', 19000, 'year'],
    ['$100k - $120k per year, paid bi-weekly', 100000, 'year'],
    ['$60,000 - $80,000 annually, plus daily meals', 60000, 'year'],
    ['$4,000/month, paid weekly', 48000, 'month'],
    ['Starting salary of £19,233 per annum 37 hours per week', 19233, 'year'],
  ]) {
    const r = record(text);
    assert.deepEqual([r.pay_min, r.period_original], [min, period], text);
  }
});

test('period words the parser reads outside the English list label the record too', () => {
  for (const [text, min, period] of [
    ['3.500€ pro Monat, 38,5h pro Woche', 42000, 'month'],
    ['R$ 8.000 por mês', 96000, 'month'],
    ['$1,000 a week', 52000, 'week'],
    ['compensation: $200+ a day', 52000, 'day'],
  ]) {
    const r = record(text);
    assert.deepEqual([r.pay_min, r.period_original], [min, period], text);
  }
});

test('text with no period word keeps the comp_period fallback', () => {
  assert.equal(periodOriginal('$100,000 - $140,000', 'year'), 'year');
  assert.equal(periodOriginal('$30 - $35', 'hour'), 'hour');
  assert.equal(periodOriginal('Competitive', 'hour'), 'hour');
  assert.equal(periodOriginal(undefined, 'year'), 'year');
});
