import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compFromAts, compFromReport, parseCompText } from '../lib/comp-fields.mjs';

function range(text) {
  const parsed = parseCompText(text);
  return parsed && [parsed.min, parsed.max, parsed.currency, parsed.period];
}

test('a stated count annualises monthly pay in 13 or 14 instalments', () => {
  for (const [text, annual, currency] of [
    ['EUR 4.200 brutto x 14', 58800, 'EUR'],
    ['CHF 9,000 x 13', 117000, 'CHF'],
    ['€4.000 x 14', 56000, 'EUR'],
    ['€ 3.500 brutto/Monat (14x jährlich)', 49000, 'EUR'],
    ['€4.000 brutto/Monat, 14 Gehälter', 56000, 'EUR'],
    ['4.000 € brutto/Monat (13 Monatsgehälter)', 52000, 'EUR'],
    ['9.000 CHF/Monat × 13', 117000, 'CHF'],
    ['€3,000 per month, 14 salaries', 42000, 'EUR'],
    ['CHF 6000 (14 salaries)', 84000, 'CHF'],
    ['€4.000/Monat (14x annually)', 56000, 'EUR'],
    ['EUR 4.200 brutto x 14 (Vollzeit)', 58800, 'EUR'],
  ]) {
    assert.deepEqual(range(text), [annual, annual, currency, 'year'], text);
  }
});

test('a count applies to both ends of a band and preserves one-sided pay', () => {
  assert.deepEqual(range('CHF 8’000–9’000 ×13'), [104000, 117000, 'CHF', 'year']);
  assert.deepEqual(range('up to €4.000 per month (14 salaries)'), [null, 56000, 'EUR', 'year']);
  assert.deepEqual(range('from 4.000 € x14'), [56000, null, 'EUR', 'year']);
});

test('different counts on Unicode-dash bands are not combined', () => {
  assert.equal(parseCompText('CHF 4000–5000/month x14; CHF 6000–7000/month x13'), null);
});

test('comma-separated bands reject conflicting counts and retain equal counts', () => {
  assert.equal(parseCompText('EUR 4000-5000 (13 salaries), EUR 6000-7000 (14 salaries)'), null);
  assert.equal(parseCompText('CHF 4000-5000/month (14 salaries), CHF 6000-7000/month (13 salaries)'), null);
  assert.deepEqual(
    range('EUR 4000-5000 (14 salaries), EUR 6000-7000 (14 salaries)'),
    [56000, 98000, 'EUR', 'year'],
  );
  const report = [
    '## Machine Summary', '', '```yaml',
    'advertised_comp: "EUR 4000-5000 (13 salaries), EUR 6000-7000 (14 salaries)"', '```', '',
  ].join('\n');
  assert.equal(compFromReport(report).status, 'ambiguous');
});

test('a counted band and an ordinary monthly band keep their own scales', () => {
  assert.deepEqual(
    range('$4000–$5000 per month; $6000–$7000 per month x14'),
    [48000, 98000, 'USD', 'year'],
  );
  assert.deepEqual(
    range('CHF 4000-5000/month; 6000-7000/month x14'),
    [48000, 98000, 'CHF', 'year'],
  );
  assert.deepEqual(
    range('CHF 4000-5000/month; 6000-7000 (14 salaries)'),
    [48000, 98000, 'CHF', 'year'],
  );
});

test('comma-separated monthly bands keep their own scales and salary suffixes', () => {
  for (const text of [
    'CHF 4000-5000/month (14 salaries), CHF 6000-7000/month',
    'CHF 4000-5000/month, 14 salaries, CHF 6000-7000/month',
    'CHF 4,000-5,000/month (14 salaries), CHF 6,000-7,000/month',
  ]) {
    assert.deepEqual(range(text), [56000, 84000, 'CHF', 'year'], text);
  }
  assert.deepEqual(
    range('CHF 6000-7000/month, CHF 4000-5000/month (14 salaries)'),
    [56000, 84000, 'CHF', 'year'],
  );
});

test('a later monthly period applies to an ordinary band without sharing its count', () => {
  assert.deepEqual(range('$200-$300; $6000-$7000 per month x14'), [2400, 98000, 'USD', 'year']);
});

test('bare and salary-labeled bands inherit currency and monthly pay without the count', () => {
  for (const text of [
    'CHF 4000-5000/month x14; 6000-7000',
    'CHF 4000-5000/month x14, 6000-7000',
    'CHF 4000-5000/month x14; 6k-7k',
    'CHF 4000-5000 per month x14; senior salary band 6000-7000',
    'CHF 4000-5000 per month x14; senior (L2) salary band 6000-7000',
    'CHF 4000-5000/month x14; 6000-7000 pro Monat',
  ]) {
    assert.deepEqual(range(text), [56000, 84000, 'CHF', 'year'], text);
  }
});

test('gross qualifiers and salary review timing preserve the two monthly bands', () => {
  for (const text of [
    'CHF 4000-5000/month x14; 6000-7000 brutto per month',
    'CHF 4000-5000/month x14; 6000-7000 gross/Monat',
    'CHF 4000-5000/month x14; 6000-7000 per month gross',
    'CHF 4000-5000 per month x14, senior salary band 6000-7000 (annual review)',
    'CHF 4000-5000 per month x14, CHF 6000-7000 (annual review) per month',
  ]) {
    assert.deepEqual(range(text), [56000, 84000, 'CHF', 'year'], text);
    const report = [
      '## Machine Summary', '', '```yaml',
      `advertised_comp: "${text}"`, '```', '',
    ].join('\n');
    const expected = {
      comp_min: 56000, comp_max: 84000, comp_currency: 'CHF',
      comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated',
    };
    assert.deepEqual(compFromReport(report).fields, expected, text);
    assert.deepEqual(compFromAts(text), expected, text);
  }
  assert.deepEqual(
    range('CHF 4000-5000 per month x14, senior salary band 6000-7000 per year'),
    [6000, 70000, 'CHF', 'year'],
  );
});

test('suffix currencies keep their bands and counts after number normalization', () => {
  for (const text of [
    '4000 € - 5000 € per month; 6000 € - 7000 € per month (14 salaries)',
    '4.000,00 € - 5.000,00 € per month, 6.000,00 € - 7.000,00 € per month (14 salaries)',
  ]) {
    assert.deepEqual(range(text), [48000, 98000, 'EUR', 'year'], text);
  }
});

test('a date range cannot inherit counted pay context', () => {
  for (const text of [
    '$4000–$5000 per month x14; effective 2025-2026',
    '$4000–$5000 per month x14, effective 2025-2026',
    '$4000–$5000 per month x14; effective 2025-2026 (monthly reporting)',
    '$4000–$5000 per month x14; 2025-2026 (monthly reporting)',
    '$4000–$5000 per month x14; 2025-2026 per contract (monthly reporting)',
    '$4000–$5000 per month x14; 2025–2026',
    '$4000–$5000 per month x14, 2025–2026',
  ]) {
    for (const bareAmounts of [false, true]) {
      const parsed = parseCompText(text, { bareAmounts });
      assert.deepEqual([parsed?.min, parsed?.max, parsed?.currency, parsed?.bands], [56000, 70000, 'USD', 1], text);
    }
  }
  assert.deepEqual(range('$4000–$5000 per month x14; 2025–2026 per month'), [24300, 70000, 'USD', 'year']);
  assert.deepEqual(range('$4000–$5000 per month x14; salary band 2025–2026'), [24300, 70000, 'USD', 'year']);
});

test('an unusable band does not discard a valid counted band', () => {
  const text = '$80–$82 per month; $6000–$7000 per month x14 (DOE)';
  assert.deepEqual(range(text), [84000, 98000, 'USD', 'year']);
  const report = [
    '## Machine Summary', '', '```yaml',
    `advertised_comp: "${text}"`, 'comp_source: none', '```', '',
  ].join('\n');
  const result = compFromReport(report);
  assert.equal(result.status, 'parsed');
  assert.equal(result.fields.comp_min, 84000);
  assert.equal(result.fields.comp_max, 98000);
});

test('named salary counts can carry trailing qualifiers', () => {
  assert.deepEqual(range('CHF 6000/month (14 salaries guaranteed)'), [84000, 84000, 'CHF', 'year']);
  assert.equal(parseCompText('CHF 4000-5000/month (14 salaries), CHF 6000-7000/month (13 salaries guaranteed)'), null);
});

test('annual and hourly pay, and counts unrelated to salary, keep their original units', () => {
  assert.deepEqual(range('€56.000 per year, paid monthly in 14 salaries'), [56000, 56000, 'EUR', 'year']);
  assert.deepEqual(range('€56.000 jährlich, paid monthly in 14 salaries'), [56000, 56000, 'EUR', 'year']);
  assert.deepEqual(range('€56.000 brutto jährlich (14x jährlich)'), [56000, 56000, 'EUR', 'year']);
  assert.deepEqual(range('€56.000, 20 hrs x14'), [56000, 56000, 'EUR', 'year']);
  assert.deepEqual(range('€30 per hour x14'), [30, 30, 'EUR', 'hour']);
  assert.deepEqual(range('€4.000 brutto/Monat'), [48000, 48000, 'EUR', 'year']);
  assert.deepEqual(range('€4.000 brutto/Monat, 14 vacation days'), [48000, 48000, 'EUR', 'year']);
  assert.deepEqual(range('€4.000 brutto/Monat x 14 months on contract'), [48000, 48000, 'EUR', 'year']);
  assert.deepEqual(range('€4.000 brutto/Monat (14% bonus)'), [48000, 48000, 'EUR', 'year']);
  assert.deepEqual(range('€4.000 brutto/Monat plus 13. Monatsgehalt'), [48000, 48000, 'EUR', 'year']);
  assert.deepEqual(range('€4.000 brutto/Monat x 14,5'), [48000, 48000, 'EUR', 'year']);
});

test('the Machine Summary preserves stated salary counts in structured pay', () => {
  const report = [
    '# Eval', '', '## Machine Summary', '', '```yaml',
    'company: X', 'role: Y', 'score: 4.0',
    'advertised_comp: "EUR 4.200 brutto x 14"', '```', '',
  ].join('\n');
  const result = compFromReport(report);
  assert.equal(result.status, 'parsed');
  assert.deepEqual(result.fields, {
    comp_min: 58800, comp_max: 58800, comp_currency: 'EUR',
    comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated',
  });
});

test('an unresolved advertised count conflict outranks recorded none', () => {
  const report = [
    '# Eval', '', '## Machine Summary', '', '```yaml',
    'company: X', 'role: Y',
    'advertised_comp: "CHF 4000-5000/month x14; CHF 6000-7000/month x13"',
    'comp_source: none', '```', '',
  ].join('\n');
  const result = compFromReport(report);
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.fields, null);
});

test('DOE does not hide a mixed-currency counted disclosure', () => {
  const text = '$4000–$5000 per month x14, €6000–€7000 per month (DOE)';
  assert.equal(parseCompText(text), null);
  const report = [
    '## Machine Summary', '', '```yaml',
    `advertised_comp: "${text}"`, 'comp_source: none', '```', '',
  ].join('\n');
  const result = compFromReport(report);
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.fields, null);
});
