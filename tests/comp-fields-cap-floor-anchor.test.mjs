// parseCompText reads a cap or floor word ("up to", "max", "from", "minimum", "+")
// only when it is said of the pay figure. The words used to count anywhere in the
// text, so "£45,000, up to 25 days holiday" lost its minimum and "$150,000 a year,
// work from home" its maximum.
// Run: node --test tests/comp-fields-cap-floor-anchor.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compFromReport, parseCompText } from '../lib/comp-fields.mjs';
import { clearsFloor, payRecord } from '../lib/pay-record.mjs';

const read = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.upTo, p.floorOnly];
};
const exact = (n) => [n, n, false, false];
const cap = (n) => [null, n, true, false];
const floor = (n) => [n, null, false, true];

test('a cap word about something else leaves the pay exact', () => {
  assert.deepEqual(read('£45,000, up to 25 days holiday'), exact(45000));
  assert.deepEqual(read('$150,000 + up to 20% bonus'), exact(150000));
  assert.deepEqual(read('Up to 10% travel. Salary $150,000'), exact(150000));
  assert.deepEqual(read('$150,000, max 2 days in the office'), exact(150000));
  assert.deepEqual(read('£45,000, maximum annual bonus 10%'), exact(45000));
  assert.deepEqual(read('£45,000, maximum after tax bonus 10%'), exact(45000));
  assert.deepEqual(read('(£45,000) maximum annual bonus 10%'), exact(45000));
  assert.deepEqual(read('(£45,000). Maximum hours apply'), exact(45000));
  assert.deepEqual(read('£45,000, maximum after-tax bonus 10%'), exact(45000));
  assert.deepEqual(read('£45,000, minimum prior experience 5 years'), exact(45000));
  assert.deepEqual(read('£45,000, maximum pension contribution 5%'), exact(45000));
});

test('a floor word about something else leaves the pay exact', () => {
  assert.deepEqual(read('$150,000 a year, work from home'), exact(150000));
  assert.deepEqual(read('Work from home: $150,000'), exact(150000));
  assert.deepEqual(read('$150,000 per year, 401(k) from day one'), exact(150000));
  assert.deepEqual(read('£45,000, minimum 2 years experience'), exact(45000));
  assert.deepEqual(read('£45,000, at least five years of experience'), exact(45000));
  assert.deepEqual(read('£45,000 a year\nAt least a degree'), exact(45000));
  assert.deepEqual(read('£45,000 at least a year of experience'), exact(45000));
  assert.deepEqual(read('$60/hour, at least a year'), exact(60));
  assert.deepEqual(read('£45,000 minimum term 12 months'), exact(45000));
  assert.deepEqual(read('$55/hr minimum 6 months'), exact(55));
  assert.deepEqual(read('£45,000 min. 2 years experience'), exact(45000));
  assert.deepEqual(read('£45,000 minimum of 2 years experience'), exact(45000));
  assert.deepEqual(read('£45,000, minimum annual bonus 10%'), exact(45000));
  // The word ends its own sentence.
  assert.deepEqual(read('Minimum. Salary $90,000'), exact(90000));
  assert.deepEqual(read('Minimum 3 years experience. Salary $90,000'), exact(90000));
});

test('a plus that leads to the next item, or follows another number, is not a floor', () => {
  assert.deepEqual(read('$150,000 + equity'), exact(150000));
  assert.deepEqual(read('£45k+bonus'), exact(45000));
  assert.deepEqual(read('£80,000 + bonus + 14% pension'), exact(80000));
  assert.deepEqual(read('£45,000 a year + equity'), exact(45000));
  assert.deepEqual(read('£45,000 + 5 PD days'), exact(45000));
  assert.deepEqual(read('£45,000 + PD days'), exact(45000));
  assert.deepEqual(read('$150,000, 5+ years of experience'), exact(150000));
});

test('a cap said of the pay is still a cap', () => {
  for (const text of [
    'up to $150,000', 'Up to and including $150,000', 'Up to  and including $150,000', 'up  to $150,000', 'no  more than $150,000', 'Up to a maximum base salary of $150,000', 'up to a competitive $150,000',
    'up to USD 150,000', 'up to approx. $150,000', 'up to c. $150,000', '**Up to:** $150,000', 'as high as $150,000',
    'Maximum base salary for this role is $150,000', 'Salary (max): $150,000', 'max. $150,000',
    'up to an annual salary of $150,000', 'up to a yearly base of $150,000', '150,000 euros maximum',
    '$150,000 maximum. 10% bonus', '$150,000 max, 25 days holiday',
    '$150,000 max plus bonus', '$150,000 max salary plus bonus', '$150,000 maximum including bonus', '$150,000 maximum before bonus', '$150,000 maximum before tax', '$150,000 max prior to bonus', '$150,000 max for holiday cover',
    'up to US $150,000', 'up to US$150,000', 'up to a base salary of HK $150,000',
    '($150,000) max', '($150,000 a year) maximum', '$150,000 a year maximum', '$150,000 a year (max)', 'up to a potential $150,000',
    '$150,000 max', '$150,000 per year (maximum)', '$150,000 is the maximum',
    '$150,000 (the absolute maximum)', '$150,000 a year (hard maximum)', '$150,000 is our absolute maximum',
    '$150,000 an annum maximum', '$150,000 per financial year maximum',
    // The code between the figure and its label is cut before the label is read.
    '150000 (USD) maximum', '$150,000 (USD) max', '€150,000 (euros) maximum',
    // What follows does not change it.
    // However many pay words stand between them.
    `up to a ${'competitive attractive '.repeat(8)}base salary of $150,000`,
    'up to $150,000 + equity', 'up to $150,000, 5+ years', 'Base up to $150k, work from home',
  ]) assert.deepEqual(read(text), cap(150000), text);
});

test('a floor said of the pay is still a floor', () => {
  for (const text of [
    'from $120,000', 'Starting salary from $120,000', 'starting at a base salary of $120,000',
    'at least $120,000', 'a minimum of $120,000', 'min. $120,000', 'from only $120,000',
    'from a yearly base of $120,000', '120,000 euros minimum', '120,000 euros (min)', '$120,000 minimum. 10% bonus',
    '$120,000 a year minimum', '$120,000 yearly minimum', '$120,000 a fiscal year minimum', '$120,000 at least', '$120,000 at least a year', '$120,000 at least a year, plus bonus', '$10,000 at least a month', '$120,000 at least p.a.', '$120,000 a year at least, plus bonus', '$120,000 at least plus bonus', 'Starting at a guaranteed base salary of $120,000',
    '$120,000 minimum', '$120,000 minimum before bonus', '$120,000 per year (min)', '$120,000+', '$120,000+ per year', '$120k +',
    'from US $120,000', 'at least AU $120,000', '$120,000 + p.a.', '$120,000 + p.a. plus equity',
    '$120,000 + a year', '$120,000 + per year', '$120,000 + DOE', '$120,000+DOE', '$120k + doe', '$120k + A YEAR',
    '($120,000) minimum', '[$120,000] min', 'Salary ($120000) minimum', '($120,000 a year) minimum', '($120,000)+',
    '$120,000 a year+', '$120,000 a year +', '120,000 USD+', '120000 (USD)+', '120000 (USD) minimum', 'USD 120,000+', '$120,000+ equity', 'From $120,000, up to 25 days holiday',
  ]) assert.deepEqual(read(text), floor(120000), text);
});

test('a word said of a removed schedule or bonus does not reach the pay', () => {
  for (const text of [
    'up to 40 hours per week, £60,000', '£60,000 40 hours/week max', '£60,000, 40 hours per week minimum',
    'from £5,000 sign-on bonus\n£60,000', '£60,000 + 40 hours/week',
  ]) assert.deepEqual(read(text), exact(60000), text);
  assert.deepEqual(read('up to 40 hours/week, £60,000 max'), cap(60000));
});

test('a local cap or floor next to the pay wins over an English word about something else', () => {
  assert.deepEqual(read('ab 60.000 €, max 2 Tage Homeoffice'), floor(60000));
  assert.deepEqual(read('bis zu 60.000 €, work from home'), cap(60000));
});

test('a labeled posting reference cannot start an up-to pay range', () => {
  for (const text of [
    'Job ref: 4512 up to $150K per year', 'Req #4512 up to $150K',
    'Job reference: 4,512 up to $150K', 'Requisition ID: ENG-4512 and up to CAD 150K',
  ]) assert.deepEqual(read(text), cap(150000), text);
  assert.deepEqual(read('4000 up to $5000 per month'), [48000, 60000, false, false]);
  assert.deepEqual(read('Job ID: 4512, salary $120K up to $150K'), [120000, 150000, false, false]);
  assert.equal(compFromReport('## D) Comp\n\nPosted pay: Job ref: 4512 up to $150K per year').status, 'none');
});

test('a pay label is no posting reference, and a reference changes nothing outside an up-to range', () => {
  const band = (min, max) => [min, max, false, false];
  for (const [text, expected] of [
    ['Salary req: 120K - 150K', band(120000, 150000)],
    ['Salary req: 120K USD', exact(120000)],
    ['Pay reference 60,000 - 70,000 EUR per year', band(60000, 70000)],
    ['Salary reference: 120000 USD per year', exact(120000)],
    ['Ref 45,000 - 55,000 GBP per year', band(45000, 55000)],
    ['Salary req: 120K up to 150K', band(120000, 150000)],
    ['Salary range ref: 120,000 up to $150,000', band(120000, 150000)],
    ['Req: 120K up to $150K', band(120000, 150000)],
    ['Salary job ref: 4512 up to $150K', cap(150000)],
  ]) assert.deepEqual(read(text), expected, text);
  const { fields } = compFromReport('## D) Comp\n\nPosted pay: Salary req: 120,000 - 150,000 USD per year (from the JD)');
  assert.deepEqual([fields.comp_min, fields.comp_max], [120000, 150000]);
});

test('two figures paid by different periods are no range, whatever stands before the second period', () => {
  for (const second of ['£50,000 gross pa', '£50,000 Net pa', '£50,000 (gross) pa', '£50,000 gross per year', '£50,000 base pa', '£50,000']) {
    assert.equal(parseCompText(`£400pd up to ${second}`), null, second);
  }
  assert.equal(parseCompText('$20/hr up to $60,000 gross per year'), null);
  assert.equal(compFromReport('## D) Comp\n\nPosted pay: £400pd up to £50,000 gross pa').status, 'none');
  assert.deepEqual(read('£400pd up to £500 gross pd'), [104000, 130000, false, false]);
  assert.deepEqual(read('£400pd up to £500'), [104000, 130000, false, false]);
});

test('a recognized period after gross or net keeps the bound attached to the pay', () => {
  for (const [text, expected, period] of [
    ['$120,000 net yearly minimum', floor(120000), 'year'],
    ['$150,000 gross a year maximum', cap(150000), 'year'],
    ['£60,000 net p.a. minimum', floor(60000), 'year'],
    ['$5,000 gross per month max', cap(60000), 'month'],
    ['£5,000 gross pm max', cap(60000), 'month'],
    ['£60,000 yearly net minimum', floor(60000), 'year'],
    ['£60,000 gross 40 hours per week max', exact(60000), null],
  ]) {
    assert.deepEqual(read(text), expected, text);
    assert.equal(parseCompText(text).statedPeriod, period, text);
  }
});

test('a shorter period after a plus is the figure\'s own only when nothing follows it', () => {
  assert.deepEqual(read('$5,000 + a month'), floor(60000));
  assert.deepEqual(read('$5,000 + a month, paid weekly'), floor(60000));
  assert.deepEqual(read('$5,000 + a month of leave'), exact(60000));
  // The shorthand: "£3,000 + pm" is the figure's own, the "pm" of "+ pm tools" is not. The amount is
  // left out: "pm" is not read as the period there, which is a separate fault.
  for (const text of ['£3,000 + pm', '£3,000 + pm, bonus', '£3,000 at least pm']) {
    const [, max, upTo, floorOnly] = read(text);
    assert.deepEqual([max, upTo, floorOnly], [null, false, true], text);
  }
  assert.deepEqual(read('£3,000 pm+'), floor(36000));
  assert.deepEqual(read('£45,000 + pm tools'), exact(45000));
});

test('"up to" between two money figures joins them, a 401K bound included', () => {
  for (const top of [400, 401]) {
    for (const join of ['and up to', 'up to', 'up  to']) {
      const p = parseCompText(`$250K ${join} $${top}K per year`);
      assert.deepEqual([p.min, p.max, p.upTo], [250000, top * 1000, false], join);
    }
  }
  assert.deepEqual(read('$250K up to $401k match'), exact(250000));
  // The second figure is no pay.
  assert.deepEqual(read('$150,000 up to 25 days holiday'), exact(150000));
  // The first figure has to be money as well: a grade or a headcount opens no range.
  for (const text of ['Grade 7 up to $150K per year', 'Team of 40 up to $150K', 'Level 5 up to $150,000']) assert.deepEqual(read(text), cap(150000), text);
  // Nor does a year, or a figure on the line above.
  for (const text of ['Start date: 2026\nUp to $150K per year', 'Start 2026 up to $150K per year', 'Job 4512\nUp to $150K']) assert.deepEqual(read(text), cap(150000), text);
  assert.deepEqual(read('£400pd up to £500pd'), [104000, 130000, false, false]);
  // A figure can be money by its ISO code alone.
  for (const text of ['GBP 400pd up to £500pd', 'GBP 400 up to GBP 500 per day']) assert.deepEqual(read(text), [104000, 130000, false, false], text);
  assert.deepEqual(read('GBP 45,000 up to GBP 50,000'), [45000, 50000, false, false]);
  assert.deepEqual(read('GBP 300 per day up to 40 days'), exact(78000));
  const hourly = parseCompText('$20/hr up to 40 hours');
  assert.deepEqual([hourly.min, hourly.max, hourly.period], [20, 20, 'hour']);
  assert.deepEqual(read('$250K and up to $401k match'), exact(250000));
  // Block D of a report is read range by range, and the plan's words can hold a digit.
  const report = (line) => compFromReport(`## D) Comp\n\n- ${line}\n`);
  const blockD = (pay) => report(`**Posted pay:** ${pay}`).fields;
  assert.equal(blockD('$250K up to $300K').comp_max, 300000);
  for (const join of ['up to', '-']) assert.equal(blockD(`$250K ${join} $401k with 5% employer match`).comp_max ?? null, null, join);
  // The period of the pay can stand behind the plan. How often it is paid is no period.
  for (const pay of ['$5,000 - $6,000 (with match) per month', '$5,000 - $6,000 (with 5% employer match) per month', '$5,000 up to $6,000 per month',
    '$5,000 up to $6,000 (with 5% employer match) a month', '$5,000 - $6,000 with 5% match a month, paid weekly']) {
    assert.deepEqual([blockD(pay).comp_min, blockD(pay).comp_max], [60000, 72000], pay);
  }
  // Figures this small read as hourly anyway, so the stated period is checked.
  assert.equal(report('Posted pay: $50 - $60 (with 5% match) an hour').statedPeriod, 'hour');
  // Inside the plan's brackets the period is the plan's.
  for (const plan of ['(5% match a month)', '(5% match, paid monthly)', '(match per month)', '(with a 5% employer match a month after the first full year of service)']) {
    for (const join of ['-', 'up to']) assert.equal(blockD(`$120,000 ${join} $150,000 ${plan}`).comp_max, 150000, `${join} ${plan}`);
  }
  assert.equal(blockD('$5,000 - $6,000 (5% match a year) per month').comp_max, 72000);
  // A label can name the period in front of the range. Other words there do not.
  for (const label of ['Posted pay per month:', '**Posted pay (per month):**', 'Posted monthly base pay:', 'Posted salary range per month:']) {
    for (const join of ['-', 'up to']) assert.equal(report(`${label} $5,000 ${join} $6,000`).fields.comp_max, 72000, `${label} ${join}`);
  }
  // "Semi-monthly" is not read as "monthly", with or without the period repeated behind the range.
  for (const line of ['Posted semi-monthly salary: $5,000 - $6,000 semi-monthly', 'Posted semi-monthly salary: $5,000 up to $6,000',
    'Posted semi monthly pay: $5,000 - $6,000', 'Posted twice monthly pay: $5,000 - $6,000', 'Posted pay twice a month: $5,000 - $6,000']) {
    const { fields, statedPeriod } = report(line);
    assert.deepEqual([fields.comp_min, fields.comp_max, statedPeriod], [120000, 144000, 'semimonth'], line);
  }
  assert.equal(report('Posted bi weekly pay: $5,000 - $6,000').statedPeriod, 'fortnight');
  // "Bi-monthly" has two meanings, so the label names no period.
  for (const label of ['bi-monthly', 'bi monthly']) assert.equal(report(`Posted ${label} salary: $5,000 - $6,000`).statedPeriod, null, label);
  assert.equal(report('Posted daily rate: £400 up to £500').fields.comp_max, 130000);
  assert.equal(report('Posted annual salary: CAD 120K up to 150K, paid monthly').fields.comp_max, 150000);
  assert.equal(report('Posted annual salary: CAD 120K up to 150K').fields.comp_currency, 'CAD');
  assert.equal(report('Monthly pay schedule: posted $120,000 - $150,000').fields.comp_max, 150000);
  assert.equal(blockD('$120,000 - $150,000 (5% match), paid monthly').comp_max, 150000);
  // The currency in front of the range is kept.
  for (const pay of ['CAD 120K up to 150K per year', 'CAD 120K - 150K per year', 'CAD 120,000 - 150,000 per year']) {
    const fields = blockD(pay);
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_currency], [120000, 150000, 'CAD'], pay);
  }
});

test('"up to" does not join figures in two currencies', () => {
  for (const text of ['A$120K up to USD 150K', 'US$120K up to CAD 150K', 'CAD $120K up to US$150K', 'USD 120K up to CAD 150K', '120K USD up to 150K CAD', '$120K up to £150K', '$120K up to AED 450K', '€60K up to $70K per year',
    'A$120K and up to USD 150K', '£100K and up to $150K', '€60K And Up To $70K per year']) {
    assert.equal(parseCompText(text), null, text);
  }
  assert.equal(compFromReport('## D) Comp\n\n- Posted pay: $120K up to £150K\n').status, 'none');
  // A bare "$" is any dollar, and each figure can carry the same mark.
  for (const [text, currency] of [['$120K up to CAD 150K', 'CAD'], ['CAD $120K up to $150K', 'CAD'], ['USD $120K up to USD $150K', 'USD'], ['€120K up to EUR 150K', 'EUR'], ['120K GBP up to 150K GBP', 'GBP'],
    ['$120K and up to $150K', 'USD'], ['$120K and up to CAD 150K', 'CAD']]) {
    const p = parseCompText(text);
    assert.deepEqual([p.min, p.max, p.currency], [120000, 150000, currency], text);
  }
});

test('"up to" does not join base pay to another part of the pay', () => {
  const posted = (pay) => compFromReport(`## D) Comp\n\nPosted pay: ${pay}\n`);
  for (const text of ['Base salary: $80K up to $160K OTE', 'Base salary: $80K up to $160K (OTE)', 'Base salary: £45,000 up to £60,000 pa OTE', 'Base salary: £45,000 up to £60,000 p.a. OTE', 'Base salary: $80K and up to $160K per year OTE',
    'Base salary: USD 80K up to USD 160K on-target earnings', 'Base salary: 80K USD up to 160K USD total compensation', 'OTE: $80K up to $160K base',
    'Base salary for this role, which depends on your experience and on where you live: $80K up to $160K OTE']) {
    assert.equal(parseCompText(text), null, text);
    assert.equal(posted(text).status, 'none', text);
  }
  // The label of the next figure, an extra on top, and two figures of one part.
  for (const text of ['Base salary: $80K up to $160K (OTE $200K)', 'Base salary: $80K up to $160K, OTE $200K', 'Base salary: $80K up to $160K plus OTE',
    'Base salary: $80K up to $160K base', '$80K up to $160K OTE', 'Total compensation: $80K up to $160K OTE']) {
    assert.deepEqual(read(text), [80000, 160000, false, false], text);
    assert.equal(posted(text).fields.comp_max, 160000, text);
  }
  for (const [text, type] of [['£45,000 - £60,000 p.a. OTE', 'ote'], ['£45,000 - £60,000 p.a. OTE £80,000', 'base'], ['£45,000 - £60,000 p.a. Bonus paid', 'base']]) {
    assert.deepEqual([posted(text).fields.comp_max, posted(text).fields.comp_type], [60000, type], text);
  }
});

test('the blanks around "up to" do not hide a second currency or period', () => {
  for (const blanks of [' ', ' '.repeat(61), '\t'.repeat(200)]) {
    for (const [first, second] of [['CAD 120K', 'USD 150K'], ['£400pd', '£500pa'], ['Base salary: $80K', '$160K OTE']]) {
      assert.equal(parseCompText(`${first}${blanks}up to${blanks}${second}`), null, `${first}, ${blanks.length} blanks`);
    }
  }
  assert.deepEqual(read(`$120K${' '.repeat(61)}up to $150K`), [120000, 150000, false, false]);
});

test('the end of a longer word is no cap word, however far in front it stands', () => {
  for (const words of [98, 99, 100, 101]) assert.deepEqual(read(`climax${' pay'.repeat(words)} $120000`), exact(120000), `${words}`);
  assert.deepEqual(read(`max${' pay'.repeat(99)} $120000`), cap(120000));
});

test('"up to" does not join figures for two periods', () => {
  for (const text of ['£400pd up to £500pa', '£400 per day up to £60,000 per year', '$20/hr up to $60,000 per year', '$20/hr up to $60,000 a year',
    '£2,000 pcm up to £30,000 pa', '$2,500 semi-monthly up to $6,000 monthly', '£700pw up to £3,500pm', '£400pd and up to £50,000 pa']) {
    assert.equal(parseCompText(text), null, text);
  }
  assert.equal(compFromReport('## D) Comp\n\n- Posted pay: £400pd up to £500pa\n').status, 'none');
  // The same period in two spellings, or behind one figure only, is one range. How often it is paid is no period.
  for (const text of ['£400pd up to £500 per day', '£400 up to £500pd', '£400pd up to £500, paid monthly']) {
    assert.deepEqual(read(text), [104000, 130000, false, false], text);
  }
  assert.deepEqual(read('$120,000 per year up to $150,000 annually'), [120000, 150000, false, false]);
  assert.deepEqual(read('£700pw up to £800pw'), [36400, 41600, false, false]);
  // Working hours are no money, so the words behind them still name a cap.
  for (const text of ['Annual salary (40 weekly hours): up to $150,000 per year', 'Annual salary, 37.5 weekly hours, up to $150,000 per year']) {
    assert.deepEqual(read(text), cap(150000), text);
  }
});

test('the pay record keeps both sides, so a floor above the pay is a clear no', () => {
  const record = (text) => {
    const p = parseCompText(text);
    return payRecord({
      comp_min: p.min, comp_max: p.max, comp_currency: p.currency, comp_period: p.period,
      comp_type: p.type, comp_source: 'jd_stated',
    }, { text });
  };
  const equity = record('$150,000 + equity');
  assert.deepEqual([equity.pay_min, equity.pay_max, equity.pay_mid], [150000, 150000, 150000]);
  assert.equal(clearsFloor(equity, 160000), false);
  assert.equal(record('$150,000, up to 25 days holiday').pay_min, 150000);
  // An open-ended floor stays unknown.
  assert.equal(clearsFloor(record('$150,000+'), 160000), null);
  assert.equal(clearsFloor(record('$150,000 a year at least'), 160000), null);
});
