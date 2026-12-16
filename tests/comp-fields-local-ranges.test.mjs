import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compFromReport, parseCompText } from '../lib/comp-fields.mjs';

const bands = [
  ['45.000 bis 60.000 €', 45000, 60000],
  ['zwischen 45.000 und 60.000 EUR', 45000, 60000],
  ['de 45.000 à 60.000 €', 45000, 60000],
  ['€45.000 à €60.000', 45000, 60000],
  ['entre 45.000 et 60.000 €', 45000, 60000],
  ['Entre 45 et 55 k€', 45000, 55000],
  ['45.000 a 60.000 euros', 45000, 60000],
  ['entre 45.000 y 60.000 euros', 45000, 60000],
  ['tra 45.000 e 60.000 €', 45000, 60000],
  ['45.000 tot 60.000 euro', 45000, 60000],
  ['van €45.000 tot €60.000', 45000, 60000],
  ['EUR 3.500 BIS 4.500 pro Monat', 42000, 54000],
];

for (const [text, min, max] of bands) {
  test(`reads both ends of ${text}`, () => {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed?.min, parsed?.max, parsed?.currency, parsed?.single], [min, max, 'EUR', false]);
  });
}

test('keeps ordinary conjunctions between unrelated figures out of pay bands', () => {
  for (const text of ['5 Jahre und 60.000 €', '2025 et 60.000 €', '10 und €60.000', '60.000 € y 30k de bonus']) {
    const parsed = parseCompText(text);
    if (text.includes('bonus')) assert.equal(parsed, null);
    else assert.deepEqual([parsed?.min, parsed?.max, parsed?.single], [60000, 60000, true]);
  }
  assert.equal(parseCompText('tra 45000 e 60000'), null);
  assert.equal(parseCompText('€45000 bis $60000'), null);
});

test('does not combine local ranges that use different periods', () => {
  assert.equal(parseCompText('45.000 bis 60.000 € per year; 3.500 bis 4.500 € per month'), null);
  assert.equal(parseCompText('45.000 bis 60.000 € per year (3.750 bis 5.000 € per month)'), null);
  const samePeriod = parseCompText('45.000 bis 60.000 € per year (50.000 bis 65.000 € per year)');
  assert.deepEqual([samePeriod?.min, samePeriod?.max], [45000, 65000]);
});

test('does not combine localized ranges that use different currencies', () => {
  assert.equal(parseCompText('€45000 bis €60000 ($50000 bis $65000)'), null);
  const sameCurrency = parseCompText('€45000 bis €60000 (€50000 bis €65000)');
  assert.deepEqual([sameCurrency?.min, sameCurrency?.max, sameCurrency?.currency], [45000, 65000, 'EUR']);
});

test('does not treat a work schedule as the upper end of a bare a range', () => {
  const parsed = parseCompText('$25 a 40-hour week, paid hourly');
  assert.deepEqual([parsed?.min, parsed?.max, parsed?.period], [25, 25, 'hour']);
  const suffixCurrency = parseCompText('45000 a 60000 €');
  assert.deepEqual([suffixCurrency?.min, suffixCurrency?.max], [45000, 60000]);
});

test('uses both bounds from advertised_comp and a posting-attributed Block D line', () => {
  const reports = [
    '## Machine Summary\n```yaml\nadvertised_comp: "45.000 bis 60.000 € brutto"\n```\n',
    '## D) Compensation\nThe posting lists zwischen 45.000 und 60.000 EUR.\n## E) Other\n',
    '## D) Compensation\nPosted range: entre 45.000 y 60.000 euros.\n## E) Other\n',
  ];
  for (const report of reports) {
    const { status, fields } = compFromReport(report);
    assert.equal(status, 'parsed');
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_currency, fields.comp_source], [45000, 60000, 'EUR', 'jd_stated']);
  }
});

test('Block D preserves a pay period stated before a localized range', () => {
  const report = '## D) Compensation\nThe posting lists a monthly salary of EUR 3.500 bis 4.500.\n## E) Other\n';
  const { status, fields } = compFromReport(report);
  assert.equal(status, 'parsed');
  assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period], [42000, 54000, 'year']);
});

test('Block D does not inherit a period from an earlier clause', () => {
  for (const ending of ['salary $90,000-$120,000 per year.', 'salary $90,000-$120,000.']) {
    const report = `## D) Compensation\nThe posting includes monthly reviews; ${ending}\n## E) Other\n`;
    const { status, fields } = compFromReport(report);
    assert.equal(status, 'parsed');
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period], [90000, 120000, 'year']);
  }
});

test('Block D preserves the salary period across an abbreviation', () => {
  for (const salary of [
    'The posting lists a monthly salary incl. allowances of EUR 3.500 bis 4.500.',
    'The posting lists a monthly salary incl. EUR 3.500 bis 4.500.',
  ]) {
    const { status, fields } = compFromReport(`## D) Compensation\n${salary}\n## E) Other\n`);
    assert.equal(status, 'parsed');
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period], [42000, 54000, 'year']);
  }
});

test('Block D distinguishes the salary period from payroll frequency', () => {
  for (const salary of [
    'The posting lists an annual salary of EUR 45.000 bis 60.000, paid monthly.',
    'The posting lists an annual salary of EUR 45.000 bis 60.000 paid monthly.',
    'The posting lists an annual salary of EUR 45.000 bis 60.000 per year, paid monthly.',
  ]) {
    const { status, fields } = compFromReport(`## D) Compensation\n${salary}\n## E) Other\n`);
    assert.equal(status, 'parsed');
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period], [45000, 60000, 'year']);
  }
});
