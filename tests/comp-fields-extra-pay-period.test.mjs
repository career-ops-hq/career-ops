// tests/comp-fields-extra-pay-period.test.mjs: in "$120,000 - $150,000 base + monthly bonus"
// the month belongs to the bonus, so the salary stays yearly.
//
// Run:  node --test tests/comp-fields-extra-pay-period.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compFromReport, parseCompText } from '../lib/comp-fields.mjs';

const range = (text) => {
  const pay = parseCompText(text);
  return pay && [pay.min, pay.max, pay.period];
};

test('the period of a bonus, commission or stipend is not the salary\'s', () => {
  for (const [text, min, max] of [
    ['$55K - $100K (Salary plus uncapped weekly commission)', 55000, 100000],
    ['$120,000 - $150,000 base + monthly bonus', 120000, 150000],
    ['$120,000 - $150,000 plus $500 monthly stipend', 120000, 150000],
    ['$120,000 - $150,000 plus $500 per month stipend', 120000, 150000],
    ['$120,000 - $150,000 plus $500/month allowance', 120000, 150000],
    ['$120,000 - $150,000 + monthly performance bonuses', 120000, 150000],
    ['$60,000 - $70,000, bi-weekly incentives', 60000, 70000],
    ['120,000 - 150,000 USD plus monthly commission', 120000, 150000],
    ['$120-150K + weekly commissions', 120000, 150000],
    ['£30,000 - £35,000 plus monthly commission', 30000, 35000],
    ['$120,000 - $150,000 + quarterly bonus', 120000, 150000],
  ]) {
    assert.deepEqual(range(text), [min, max, 'year'], text);
  }
});

test('the salary\'s own period still counts beside a bonus', () => {
  for (const [text, min, max] of [
    ['$5,000 - $6,000 monthly plus bonus', 60000, 72000],
    ['$5,000 - $6,000 per month', 60000, 72000],
    ['$5,000 - $6,000 per month + monthly bonus', 60000, 72000],
    ['$25,000 per month plus monthly bonus', 300000, 300000],
    ['$25,000 monthly salary and bonus', 300000, 300000],
  ]) {
    assert.deepEqual(range(text), [min, max, 'year'], text);
  }
});

test('a figure too small for a year keeps the only period the text gives', () => {
  assert.deepEqual(range('$5,000 - $6,000 with monthly bonus'), [60000, 72000, 'year']);
  // ¥400,000 is a month of pay, not a year of it.
  assert.deepEqual(range('JPY 400,000 with monthly allowance'), [4800000, 4800000, 'year']);
});

test('a figure that is not money does not make the salary yearly', () => {
  assert.deepEqual(range('100,000 customers. $5,000 with monthly bonus'), [60000, 60000, 'year']);
});

test('a report\'s advertised_comp keeps the yearly range', () => {
  const report = ['## Machine Summary', '', '```yaml', 'advertised_comp: "$55K - $100K (Salary plus uncapped weekly commission)"', '```', ''].join('\n');
  const { fields } = compFromReport(report);
  assert.deepEqual([fields?.comp_min, fields?.comp_max], [55000, 100000]);
});

test('a long run of periods or words is read in linear time', () => {
  for (const text of [
    `$120,000 ${'monthly '.repeat(20000)}`,
    `$120,000 monthly ${'performance '.repeat(20000)}`,
    `$120,000 monthly${' '.repeat(100000)}x`,
    `${'$5,000 monthly bonus '.repeat(8000)}`,
  ]) {
    const started = performance.now();
    parseCompText(text);
    assert.ok(performance.now() - started < 1500, `${text.slice(0, 30)}: ${Math.round(performance.now() - started)} ms`);
  }
});
