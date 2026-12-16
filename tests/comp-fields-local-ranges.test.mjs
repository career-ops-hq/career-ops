import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAtsComp, compFromReport, parseCompText } from '../lib/comp-fields.mjs';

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

test('reads the pay period after a descriptive parenthesis', () => {
  for (const [text, min, max] of [
    ['$3,500-$4,500 (gross) per month', 42000, 54000],
    ['$3,500-$4,500 (40 hours) per month', 42000, 54000],
    ['$3,500-$4,500 (40 hours per week) per month', 42000, 54000],
    ['€3.500 bis €4.500 (brutto) pro Monat', 42000, 54000],
    ['$3,500-$4,500 (gross) per month; $4,000-$5,000 per month', 42000, 60000],
  ]) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed?.min, parsed?.max], [min, max]);
  }
  assert.equal(parseCompText('$3,500-$4,500 (gross) per month; $45,000-$60,000 per year'), null);
  assert.equal(parseCompText('$3,500-$4,500 (gross) per month ($45,000-$60,000 per year)'), null);
  assert.equal(parseCompText('$3,500-$4,500 (gross) per month or $45,000-$60,000 per year'), null);
  const conflict = '€45.000 bis €60.000 per year (gross), or monthly salary of €3.750 bis €5.000';
  assert.equal(parseCompText(conflict), null);
  const report = `## Machine Summary\n\`\`\`yaml\nadvertised_comp: "${conflict}"\n\`\`\`\n`;
  assert.equal(compFromReport(report).status, 'ambiguous');
  const compatible = parseCompText('€3.500 bis €4.500 (gross), or monthly salary of €4.000 bis €5.000');
  assert.deepEqual([compatible?.min, compatible?.max], [42000, 60000]);
});

test('keeps comma-delimited payroll wording with the preceding range', () => {
  for (const text of [
    '$3,500-$4,500, paid monthly, or $45,000-$60,000 per year',
    '$3,500-$4,500 (gross), paid monthly, or $45,000-$60,000 per year',
    '€3.500 bis €4.500, paid monthly, or €45.000 bis €60.000 per year',
    '€3.500 bis €4.500, paid monthly, €45.000 bis €60.000 per year',
    '€3.500 bis €4.500, monthly, or €45.000 bis €60.000 per year',
  ]) {
    assert.equal(parseCompText(text), null, text);
  }
  const parsed = parseCompText('€3.500 bis €4.500, paid monthly, or €4.000 bis €5.000 per month');
  assert.deepEqual([parsed?.min, parsed?.max], [42000, 60000]);
});

test('uses an explicit currency label for unqualified dollar signs', () => {
  const salary = 'CAD: $45,000-$60,000 per year';
  assert.equal(parseCompText(salary)?.currency, 'CAD');
  assert.equal(parseCompText('$45,000-$60,000 per year')?.currency, 'USD');
  assert.equal(parseCompText('CAD: US$45,000-US$60,000')?.currency, 'USD');
  assert.equal(parseCompText('CAD: $45,000-$60,000; AUD: $50,000-$65,000'), null);
  assert.equal(parseCompText('CAD: $45,000-$60,000; US$50,000-US$65,000'), null);
  for (const report of [
    `## Machine Summary\n\`\`\`yaml\nadvertised_comp: "${salary}"\n\`\`\`\n`,
    `## D) Compensation\nThe posting lists a salary in ${salary}.\n## E) Other\n`,
  ]) {
    assert.equal(compFromReport(report).fields?.comp_currency, 'CAD');
  }
});

test('preserves an explicit currency label followed by a qualifier', () => {
  for (const [salary, currency] of [
    ['Salary in CAD (gross): $90,000-$120,000 per year', 'CAD'],
    ['Salary in AUD (gross, before tax): $90,000 bis $120,000 per year', 'AUD'],
    ['Salary in CAD (gross): US$90,000-US$120,000 per year', 'USD'],
  ]) {
    const parsed = parseCompText(salary);
    assert.deepEqual([parsed?.min, parsed?.max, parsed?.currency], [90000, 120000, currency], salary);
    const { status, fields } = compFromReport(`## D) Compensation\nThe posting lists ${salary}.\n## E) Other\n`);
    assert.equal(status, 'parsed', salary);
    assert.equal(fields.comp_currency, currency, salary);
    const updated = applyAtsComp('## Machine Summary\n```yaml\nscore: 4\n```\n', salary);
    const atsFields = compFromReport(updated ?? '').fields;
    assert.deepEqual([atsFields?.comp_currency, atsFields?.comp_source], [currency, 'jd_stated'], salary);
  }
});

test('uses a stated localized salary unit ahead of payroll frequency', () => {
  for (const [salary, min, max] of [
    ['€45.000 bis €60.000 pro Jahr, paid monthly', 45000, 60000],
    ['€3.500 bis €4.500 pro Monat, payable weekly', 42000, 54000],
    ['€3.500 bis €4.500, paid monthly', 42000, 54000],
  ]) {
    const parsed = parseCompText(salary);
    assert.deepEqual([parsed?.min, parsed?.max], [min, max], salary);
    const { status, fields } = compFromReport(`## D) Compensation\nThe posting lists ${salary}.\n## E) Other\n`);
    assert.equal(status, 'parsed', salary);
    assert.deepEqual([fields.comp_min, fields.comp_max], [min, max], salary);
  }
});

test('combines English and localized ranges only when their currencies and periods agree', () => {
  for (const text of [
    'EUR 45,000 to EUR 60,000 per year (USD 3.500 bis 4.500 per month)',
    'EUR 45,000 to EUR 60,000 per year (EUR 3.500 bis 4.500 per month)',
    'EUR 45,000 to EUR 60,000 per year (USD 50.000 bis 65.000 per year)',
    'EUR 45,000 to EUR 60,000 per year (monthly EUR 3.500 bis 4.500)',
    'EUR 3,500 to EUR 4,500 per month (EUR 50k bis 65k pro Jahr)',
  ]) {
    assert.equal(parseCompText(text), null);
    const report = `## Machine Summary\n\`\`\`yaml\nadvertised_comp: "${text}"\n\`\`\`\n`;
    assert.equal(compFromReport(report).status, 'ambiguous');
  }
  const parsed = parseCompText('EUR 45,000 to EUR 60,000 per year (EUR 50.000 bis 65.000 per year)');
  assert.deepEqual([parsed?.min, parsed?.max, parsed?.currency], [45000, 65000, 'EUR']);
});

test('uses the period from the pay ranges when annualising advertised pay', () => {
  for (const [text, expected] of [
    ['€45000 bis €60000; monthly reviews; €50000 bis €65000 per year', [45000, 65000]],
    ['€4500 bis €6000; annual reviews; €5000 bis €6500 per month', [54000, 78000]],
    ['€4500 bis €6000 (monthly)', [54000, 72000]],
  ]) {
    const report = `## Machine Summary\n\`\`\`yaml\nadvertised_comp: "${text}"\n\`\`\`\n`;
    const { status, fields } = compFromReport(report);
    assert.equal(status, 'parsed');
    assert.deepEqual([fields.comp_min, fields.comp_max], expected);
  }
});

test('discards review counters before comparing pay periods', () => {
  for (const timing of ['monthly reviews in months 1 to 2', 'reviews on days 90 to 120, then weekly', 'reviews at 90 to 120 days, then weekly']) {
    const parsed = parseCompText(`EUR 45,000 to EUR 60,000 per year (${timing})`);
    assert.deepEqual([parsed?.min, parsed?.max, parsed?.bands], [45000, 60000, 1]);
  }
  const pay = parseCompText('EUR 90 to 120 per day');
  assert.deepEqual([pay?.min, pay?.max, pay?.bands], [23400, 31200, 1]);
});

test('keeps a pay period alongside review wording in the same qualifier', () => {
  for (const text of [
    '$3,500-$4,500 (per month, with performance reviews)',
    '$3,500-$4,500 (per month with performance reviews)',
    '$3,500-$4,500 (with annual reviews, per month)',
  ]) {
    const report = `## Machine Summary\n\`\`\`yaml\nadvertised_comp: "${text}"\n\`\`\`\n`;
    const { status, fields } = compFromReport(report);
    assert.equal(status, 'parsed');
    assert.deepEqual([fields.comp_min, fields.comp_max], [42000, 54000], text);
  }
});

test('Block D treats otherwise identical pay ranges in different currencies as alternatives', () => {
  for (const [first, second, range] of [
    ['EUR', 'USD', '45k bis 60k'],
    ['USD', 'EUR', '45k bis 60k'],
    ['EUR', 'EUR', '45k bis 60k'],
    ['CAD', 'USD', '$45k bis $60k'],
    ['CAD', 'CAD', '$45k bis $60k'],
  ]) {
    const text = `The posting lists ${first} ${range} per year and also offers a separate ${second} ${range} per year.`;
    const { status, fields } = compFromReport(`## D) Compensation\n${text}\n## E) Other\n`);
    assert.equal(status, first === second ? 'parsed' : 'ambiguous');
    assert.equal(fields?.comp_currency, first === second ? first : undefined);
  }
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

test('Block D keeps a trailing pay period after a work schedule qualifier', () => {
  const report = '## D) Compensation\nThe posting lists $3,500-$4,500 (40 hours per week) per month.\n## E) Other\n';
  const { status, fields } = compFromReport(report);
  assert.equal(status, 'parsed');
  assert.deepEqual([fields.comp_min, fields.comp_max], [42000, 54000]);
});

test('Block D preserves a pay period stated before a localized range', () => {
  for (const salary of [
    'a monthly salary of EUR 3.500 bis 4.500',
    'monthly pay, salary range EUR 3.500 bis 4.500',
    'monthly compensation, the salary range is $3,500-$4,500',
  ]) {
    const report = `## D) Compensation\nThe posting lists ${salary}.\n## E) Other\n`;
    const { status, fields } = compFromReport(report);
    assert.equal(status, 'parsed', salary);
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period], [42000, 54000, 'year'], salary);
  }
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

test('Block D keeps an earlier bonus period separate from the salary', () => {
  for (const range of ['EUR 3.500 bis 4.500', '$3,500-$4,500']) {
    const salary = `The posting offers an annual bonus and a salary of ${range} paid monthly.`;
    const { status, fields } = compFromReport(`## D) Compensation\n${salary}\n## E) Other\n`);
    assert.equal(status, 'parsed');
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period], [42000, 54000, 'year']);
  }
});

test('Block D uses the salary clause’s period when another benefit has its own period', () => {
  for (const [salary, min, max] of [
    ['a monthly stipend and a salary of $90,000-$120,000', 90000, 120000],
    ['a monthly stipend and a salary of EUR 90.000 bis 120.000', 90000, 120000],
    ['a monthly stipend, salary range EUR 90.000 bis 120.000', 90000, 120000],
    ['monthly pay, annual salary range EUR 90.000 bis 120.000', 90000, 120000],
    ['annual benefits plus a monthly salary of EUR 3.500 bis 4.500', 42000, 54000],
  ]) {
    const report = `## D) Compensation\nThe posting offers ${salary}.\n## E) Other\n`;
    const { status, fields } = compFromReport(report);
    assert.equal(status, 'parsed');
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period, fields.comp_source], [min, max, 'year', 'jd_stated']);
  }
});

test('Block D preserves benchmark attribution through punctuation on the same line', () => {
  for (const separator of ['!', '?']) {
    const report = `## D) Compensation\nMarket benchmark only${separator} Base salary: $90,000-$110,000.\n## E) Other\n## Machine Summary\n\`\`\`yaml\nscore: 4\n\`\`\`\n`;
    assert.equal(compFromReport(report).fields?.comp_source, 'none');
    const updated = applyAtsComp(report, '120000-140000 USD');
    const { fields } = compFromReport(updated ?? '');
    assert.deepEqual([fields?.comp_min, fields?.comp_max, fields?.comp_source], [120000, 140000, 'jd_stated']);
  }
});

test('payroll words in the salary clause cannot give an earlier bonus control of the pay period', () => {
  for (const [advertised, min, max] of [
    ['Bonus $5,000 a year; salary paid $3,500-$4,500 per month', 42000, 54000],
    ['Annual bonus and monthly salary paid €3.500 bis €4.500', 42000, 54000],
    ['€3.500 bis €4.500 pro Monat, paid weekly', 42000, 54000],
  ]) {
    const report = `## Machine Summary\n\`\`\`yaml\nadvertised_comp: "${advertised}"\n\`\`\`\n`;
    const { status, fields } = compFromReport(report);
    assert.equal(status, 'parsed', advertised);
    assert.deepEqual([fields.comp_min, fields.comp_max], [min, max], advertised);
  }
});

test('Block D skips benefit bands before determining posted pay or ATS eligibility', () => {
  const blockD = (text) => `## Machine Summary\n\`\`\`yaml\nscore: 4\n\`\`\`\n## D) Compensation\n${text}\n## E) Other\n`;
  const benefit = 'The posting offers a relocation allowance of €5.000 bis €10.000';
  const report = blockD(`${benefit}.`);
  assert.equal(compFromReport(report).fields?.comp_source, 'none');
  const updated = applyAtsComp(report, 'EUR 45000-60000');
  const { fields } = compFromReport(updated ?? '');
  assert.deepEqual([fields?.comp_min, fields?.comp_max, fields?.comp_source], [45000, 60000, 'jd_stated']);
  const mixed = compFromReport(blockD(`${benefit} and a salary of €45.000 bis €60.000.`));
  assert.deepEqual([mixed.fields?.comp_min, mixed.fields?.comp_max], [45000, 60000]);
});

test('salary bounds retain their unit after min. and max. without joining separate sentences', () => {
  for (const limit of ['min.', 'max.']) {
    for (const range of ['$3,500-$4,500', 'EUR 3.500 bis 4.500']) {
      const salary = `Monthly salary ${limit} ${range}`;
      const parsed = parseCompText(salary);
      assert.deepEqual([parsed?.min, parsed?.max], [42000, 54000], salary);
      const block = compFromReport(`## D) Compensation\nThe posting lists ${salary}.\n## E) Other\n`);
      assert.deepEqual([block.fields?.comp_min, block.fields?.comp_max], [42000, 54000], salary);
    }
    const separate = parseCompText(`Monthly bonus of 500 ${limit} Annual salary $90,000-$120,000`);
    assert.deepEqual([separate?.min, separate?.max], [90000, 120000], limit);
  }
});

test('salary range context distinguishes pay labels from adjacent wording', () => {
  for (const [salary, min, max, currency] of [
    ['Salary in CAD is $90,000-$120,000 per year', 90000, 120000, 'CAD'],
    ['Salary in CAD is US$90,000-US$120,000 per year', 90000, 120000, 'USD'],
    ['€45.000 bis €60.000 pro Jahr, with monthly payments', 45000, 60000, 'EUR'],
    ['$3,500-$4,500 (40 hours (full time)) per month', 42000, 54000, 'USD'],
  ]) {
    const parsed = parseCompText(salary);
    assert.deepEqual([parsed?.min, parsed?.max, parsed?.currency], [min, max, currency], salary);
    const report = compFromReport(`## D) Compensation\nThe posting lists ${salary}.\n## E) Other\n`);
    assert.deepEqual([report.fields?.comp_min, report.fields?.comp_max, report.fields?.comp_currency], [min, max, currency], salary);
  }
});

test('Block D excludes benefit-only ranges and preserves salary stated alongside benefits', () => {
  const blockD = (text) => `## Machine Summary\n\`\`\`yaml\nscore: 4\n\`\`\`\n## D) Compensation\nThe posting ${text}.\n## E) Other\n`;
  for (const text of [
    'offers a signing bonus of €5.000 bis €10.000',
    'offers a relocation allowance set at €5.000 bis €10.000',
  ]) {
    const report = blockD(text);
    assert.equal(compFromReport(report).fields?.comp_source, 'none', text);
    assert.equal(compFromReport(applyAtsComp(report, 'EUR 45000-60000')).fields?.comp_min, 45000, text);
  }
  for (const text of [
    'offers a monthly stipend in addition to a salary of $90,000-$120,000',
    'lists base salary excluding bonuses: $90,000-$120,000',
  ]) {
    const report = blockD(text);
    const { fields } = compFromReport(report);
    assert.deepEqual([fields?.comp_min, fields?.comp_max], [90000, 120000], text);
    assert.equal(applyAtsComp(report, '120000-140000 USD'), null, text);
  }
});
