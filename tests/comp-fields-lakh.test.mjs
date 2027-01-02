// parseCompText reads the units Indian postings count pay in: lakh (100,000),
// crore (10,000,000) and LPA, lakh per annum. "₹18-24 LPA" was stored as 18 to
// 24 rupees an hour, and "12-18 LPA" or "₹12L - ₹18L" as no pay at all.
//
// Run: node test-all.mjs --only comp-fields-lakh
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compFromAts, compFromReport, parseCompText } from '../lib/comp-fields.mjs';

const read = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};
const LAKH = 100_000;

test('LPA is lakh per annum, with or without the rupee sign', () => {
  for (const text of ['₹18-24 LPA', '₹18 – ₹24 LPA', '18-24 LPA', '18 to 24 lpa', 'INR 18-24 LPA', 'Rs. 18-24 LPA', 'CTC: 18 LPA - 24 LPA', 'CTC 18-24 LPA', '₹18-24 LPA + ESOPs', '18-24 LPA Customer Success Manager']) {
    assert.deepEqual(read(text), [18 * LAKH, 24 * LAKH, 'INR', 'year'], text);
  }
  assert.equal(parseCompText('₹18-24 LPA').statedPeriod, 'year');
  assert.equal(parseCompText('₹18-24 LPA').periodInferred, false);
  assert.deepEqual(read('3.5 LPA - 5 LPA'), [350_000, 500_000, 'INR', 'year']);
});

test('lakh and crore figures, each bound with its own unit', () => {
  for (const [text, min, max] of [
    ['₹12L - ₹18L', 12 * LAKH, 18 * LAKH],
    ['₹12 - 18 Lakhs', 12 * LAKH, 18 * LAKH],
    ['12-15 lakhs per annum', 12 * LAKH, 15 * LAKH],
    ['INR 8-12 lacs p.a.', 8 * LAKH, 12 * LAKH],
    ['₹80 lakh - ₹1.2 crore', 80 * LAKH, 120 * LAKH],
    ['₹1.2 Cr - ₹1.6 Cr', 120 * LAKH, 160 * LAKH],
    ['Salary: 25 lakh', 25 * LAKH, 25 * LAKH],
    ['₹2.15 lakh', 215_000, 215_000],
    ['Salary: 1,000 lakhs', 1000 * LAKH, 1000 * LAKH],
    ['CTC: 12L - 18L', 12 * LAKH, 18 * LAKH],
    ['Salary: 1.2 - 1.8 Cr', 120 * LAKH, 180 * LAKH],
  ]) assert.deepEqual(read(text), [min, max, 'INR', 'year'], text);
});

test('the period, cap and floor words around the figure still count', () => {
  assert.deepEqual(read('₹1.5 - 2 lakh per month'), [18 * LAKH, 24 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('₹50,000 - 1 lakh per month'), [6 * LAKH, 12 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('1-2 lakh p.c.m.'), [12 * LAKH, 24 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('Up to 30 LPA'), [null, 30 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('18+ LPA'), [18 * LAKH, null, 'INR', 'year']);
  assert.deepEqual(read('18 LPA+'), [18 * LAKH, null, 'INR', 'year']);
  assert.deepEqual(read('MAX 30 LPA'), [null, 30 * LAKH, 'INR', 'year']);
});

test('"Rs." before a figure is the rupee sign', () => {
  assert.deepEqual(read('Rs. 12,00,000 - 18,00,000 per annum'), [12 * LAKH, 18 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('Rs 50K/month'), [6 * LAKH, 6 * LAKH, 'INR', 'year']);
  assert.equal(read('RS485 and RS232 interfaces'), null);
});

test('a joining bonus in lakh is not the pay', () => {
  assert.deepEqual(read('₹20-25 LPA, ₹2 lakh joining bonus'), [20 * LAKH, 25 * LAKH, 'INR', 'year']);
});

test('a lakh of another currency keeps that currency', () => {
  assert.deepEqual(read('USD 2 lakh per annum'), [200_000, 200_000, 'USD', 'year']);
  assert.deepEqual(read('2 lakh AED per annum'), [200_000, 200_000, 'AED', 'year']);
  assert.deepEqual(read('Salary: 2 lakh $ per annum'), [200_000, 200_000, 'USD', 'year']);
  assert.deepEqual(read('₹18 lakh, $500 for books'), [18 * LAKH, 18 * LAKH, 'INR', 'year']);
});

test('the rupees of other countries are left alone, wherever the code stands', () => {
  for (const text of [
    'PKR 2 lakh per month', 'PKR  2 lakh per month', 'PKR   2-3 lakh per month', 'Salary (PKR): 2 lakh per month',
    'Salary: 2 lakh PKR per month', 'Rs. 2 lakh PKR per month', 'Rs. 50,000 PKR per month', 'Rs. 50,000 - 80,000 per month (NPR)',
    'Salary: 2 lakh taka per month', 'Salary: 2 lakh dollars per annum',
  ]) assert.equal(read(text), null, text);
});

test('non-breaking spaces read as ordinary ones', () => {
  assert.deepEqual(read('₹18 lakh - ₹24\u00a0lakh'), [18 * LAKH, 24 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('₹18\u00a0-\u00a024\u00a0LPA'), [18 * LAKH, 24 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('₹18\u202f–\u202f24\u202fLPA'), [18 * LAKH, 24 * LAKH, 'INR', 'year']);
  const report = '# Acme\n\n## D) Comp\n\n- Posted range: ₹18\u00a0-\u00a024\u00a0LPA.\n\n## E) Plan\n';
  const parsed = compFromReport(report);
  assert.deepEqual([parsed.fields.comp_min, parsed.fields.comp_max, parsed.fields.comp_period], [18 * LAKH, 24 * LAKH, 'year']);
  assert.deepEqual(parsed.evidence, ['- Posted range: ₹18\u00a0-\u00a024\u00a0LPA.']);
});

test('the company\'s money beside the pay is not a second amount', () => {
  for (const text of [
    '₹18,00,000 per annum, company revenue ₹50 crore', '₹18 lakh per annum. We raised ₹80 crore in Series B',
    '₹18 lakh per annum, managing a ₹10 crore budget', '₹18 lakh per annum. ₹80 Cr+ ARR', '₹18 lakh per annum at a ₹500 crore company',
  ]) assert.deepEqual(read(text), [18 * LAKH, 18 * LAKH, 'INR', 'year'], text);
  // The same words in a job title or before a pay range change nothing.
  for (const text of ['Revenue Manager ₹18 lakh per annum', 'Investment Banking - ₹18 lakh', 'Budget: ₹18 lakh', '₹18 lakh, company car']) {
    assert.deepEqual(read(text), [18 * LAKH, 18 * LAKH, 'INR', 'year'], text);
  }
});

test('people and other units are not pay', () => {
  for (const text of ['50 lakh users', '10 crore downloads', 'a team of 12 L2 engineers', '20 l tank', '12 cr', 'Salary: 50 lakh users']) {
    assert.equal(read(text), null, text);
  }
});

test('other pay text reads as before', () => {
  assert.deepEqual(read('₹12,00,000 - ₹18,00,000'), [12 * LAKH, 18 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('₹400 - ₹600 per hour'), [400, 600, 'INR', 'hour']);
  assert.deepEqual(read('$120,000 - $150,000 per year, 8 hrs 5 days'), [120_000, 150_000, 'USD', 'year']);
});

test('a report and a pipeline cell store the yearly figure', () => {
  const report = '# Acme\n\n## D) Comp\n\n- Posted range: ₹18 LPA – ₹24 LPA.\n\n## E) Plan\n';
  const parsed = compFromReport(report);
  assert.equal(parsed.status, 'parsed');
  assert.deepEqual([parsed.fields.comp_min, parsed.fields.comp_max, parsed.fields.comp_currency, parsed.fields.comp_period], [18 * LAKH, 24 * LAKH, 'INR', 'year']);
  assert.deepEqual(parsed.evidence, ['- Posted range: ₹18 LPA – ₹24 LPA.']);
  assert.equal(compFromAts('18-24 LPA').comp_max, 24 * LAKH);
});

test('pay stated in another currency too keeps that currency', () => {
  for (const [text, min, max, code] of [
    ['$100,000 - $120,000 (India: 18-24 LPA)', 100_000, 120_000, 'USD'],
    ['$100,000 - $120,000 per year. India: 18-24 LPA', 100_000, 120_000, 'USD'],
    ['USD 100,000 - 120,000 (India: ₹18-24 LPA)', 100_000, 120_000, 'USD'],
    ['€60,000 - €80,000; India 18-24 LPA', 60_000, 80_000, 'EUR'],
    ['£50,000, 18-24 LPA in India', 50_000, 50_000, 'GBP'],
    ['$8,000 per month | India: 18-24 LPA', 96_000, 96_000, 'USD'],
    ['$100-120k / 18-24 LPA', 100_000, 120_000, 'USD'],
    ['$100-120K (India: 18-24 LPA)', 100_000, 120_000, 'USD'],
    ['€60 000 - €80 000, India 18-24 LPA', 60_000, 80_000, 'EUR'],
    // The period of the dropped figure goes with it.
    ['₹1.5-2 lakh per month ($22,000 - $29,000)', 22_000, 29_000, 'USD'],
    ['₹18-24 LPA ($22,000 - $29,000)', 22_000, 29_000, 'USD'],
  ]) assert.deepEqual(read(text), [min, max, code, 'year'], text);
});

test('a dollar figure that is not the pay changes nothing', () => {
  for (const text of [
    '₹18-24 LPA, $50,000 training budget', '₹18-24 LPA, $10,000 joining bonus', '₹18-24 LPA, $2,000 learning budget',
    '₹18-24 LPA, $200,000 in funding', '₹18-24 LPA, $10,000 in stock options', '₹18-24 LPA, $100k AWS credits',
    '₹18-24 LPA, stock worth USD 50,000', '₹18-24 LPA. You close $100k-$500k deals', '₹18-24 LPA at a $2 billion company',
  ]) assert.deepEqual(read(text), [18 * LAKH, 24 * LAKH, 'INR', 'year'], text);
  // Beside dollars that are the pay, the extra stays out as before.
  assert.deepEqual(read('$100,000 - $120,000, India: 18-24 LPA, $50,000 training budget'), [100_000, 120_000, 'USD', 'year']);
});

test('three countries with three currencies stay unread', () => {
  assert.equal(parseCompText('US: $100,000 | UK: £70,000 | India: 18-24 LPA'), null);
});

test('a market figure in dollars does not hide the posted range', () => {
  const { fields } = compFromReport('## D) Comp and Demand\n\n- Posted range ₹18-24 LPA; market $100,000 - $120,000\n');
  assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_currency], [18 * LAKH, 24 * LAKH, 'INR']);
});

test('a range from lakh to full rupees keeps both bounds', () => {
  for (const text of ['₹18 lakh - ₹24,00,000', 'CTC: ₹18 lakh - ₹24,00,000', '₹18,00,000 - ₹24 lakh', '18 lakh to ₹24,00,000 per annum']) {
    assert.deepEqual(read(text), [18 * LAKH, 24 * LAKH, 'INR', 'year'], text);
  }
});

test('in a report, a period or a bonus label before the range counts', () => {
  const of = (line) => compFromReport(`## D) Comp and Demand\n\n- ${line}\n`);
  for (const line of ['Posted monthly salary: ₹1.5-2 lakh', 'Posted salary per month: ₹1.5-2 lakh']) {
    const { fields } = of(line);
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period], [18 * LAKH, 24 * LAKH, 'year'], line);
  }
  // "Paid monthly" says how the yearly salary is paid out.
  for (const line of [
    'Paid monthly, posted range: ₹18,00,000 - ₹24,00,000, ₹1 lakh relocation',
    'Paid monthly, posted range: ₹18-24 lakh', 'Posted monthly salary: ₹18-24 LPA',
  ]) {
    const { fields } = of(line);
    assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_period], [18 * LAKH, 24 * LAKH, 'year'], line);
  }
  assert.equal(of('Posted joining bonus: ₹1-2 lakh').status, 'none');
});

test('a relocation amount beside the salary is an extra', () => {
  for (const text of [
    '₹15,00,000 CTC + ₹1 lakh relocation', '₹15,00,000 CTC, relocation up to ₹1 lakh', '₹15 LPA plus relocation assistance of ₹1 lakh',
    '₹15 LPA, ₹1 lakh towards relocation', '₹15 LPA + ₹1 lakh travel allowance',
  ]) assert.deepEqual(read(text), [15 * LAKH, 15 * LAKH, 'INR', 'year'], text);
});

test('a bare lakh figure beside the marked pay is something else', () => {
  for (const text of [
    '₹18,00,000 per annum, ₹1 lakh laptop allowance', '₹18 LPA, stock options of ₹5 lakh', 'PF of ₹1.8 lakh. CTC: ₹18 lakh',
    '₹18 lakh per annum + ₹3 lakh performance pay', '₹18 lakh per annum + ₹2-3 lakh performance pay',
    '₹18,00,000 CTC + ₹1-2 lakh performance pay',
  ]) assert.deepEqual(read(text), [18 * LAKH, 18 * LAKH, 'INR', 'year'], text);
});

test('insurance, shares and variable pay beside the salary are extras', () => {
  for (const text of [
    '₹18,00,000 per annum, ₹5 lakh health insurance', '₹18 LPA, ₹50 lakh life cover', '₹18 LPA, medical cover of ₹5 lakh',
    '₹18 LPA + ₹2 lakh ESOPs', '₹18 lakh + ₹2 lakh ESOPs', '₹18 lakh + $50,000 training budget', '₹18 LPA fixed + ₹3 lakh variable', 'Insurance Manager ₹18 lakh per annum',
    '₹18 lakh, maximum health insurance of ₹5 lakh', '₹18 lakh per annum + $3 million Series A',
  ]) assert.deepEqual(read(text), [18 * LAKH, 18 * LAKH, 'INR', 'year'], text);
});

test('a salary given twice, per year and per month, counts once', () => {
  for (const text of [
    '₹15,00,000 per annum (₹1.25 lakh per month)', '₹15,00,000 (15 LPA)', '₹1,25,000 per month (₹15 LPA)', 'Monthly: ₹1.25 lakh (15 LPA)',
  ]) assert.deepEqual(read(text), [15 * LAKH, 15 * LAKH, 'INR', 'year'], text);
  for (const text of [
    '₹18-24 LPA (₹1.5-2 lakh per month)', '₹1.5-2 lakh per month (18-24 LPA)',
    '₹18,00,000 - ₹24,00,000 per annum (₹1.5-2 lakh per month)', '₹1,50,000 - ₹2,00,000 per month (₹18-24 lakh per annum)',
  ]) assert.deepEqual(read(text), [18 * LAKH, 24 * LAKH, 'INR', 'year'], text);
  const report = '# Acme\n\n## D) Comp\n\n- Posted monthly salary: ₹1.5-2 lakh (₹150000-₹200000 per month)\n\n## E) Plan\n';
  const { fields } = compFromReport(report);
  assert.deepEqual([fields.comp_min, fields.comp_max], [18 * LAKH, 24 * LAKH]);
});

test('a salary given twice keeps its range, its period and its "up to"', () => {
  for (const text of [
    'Posted range: ₹18-24 LPA (minimum ₹18,00,000, maximum ₹24,00,000)', 'Minimum ₹18,00,000, maximum ₹24,00,000 (18-24 LPA)',
    '₹18-24 LPA (₹18,00,000 - ₹24,00,000), paid monthly', '₹18,00,000 - ₹24,00,000 (18-24 LPA), paid monthly',
    '18-24 LPA (Rs. 1,50,000 - 2,00,000/- per month)',
  ]) assert.deepEqual(read(text), [18 * LAKH, 24 * LAKH, 'INR', 'year'], text);
  for (const text of [
    'Up to 18 LPA (₹18,00,000 per annum)', 'Up to ₹18,00,000 (18 LPA)', 'Up to ₹1.5 lakh per month (₹18,00,000 per annum)', '18 LPA (up to ₹18,00,000)',
  ]) assert.deepEqual(read(text), [null, 18 * LAKH, 'INR', 'year'], text);
  for (const text of ['18 LPA+ (₹18,00,000 per annum)', '₹18,00,000 per annum (18 LPA+)']) {
    assert.deepEqual(read(text), [18 * LAKH, null, 'INR', 'year'], text);
  }
  assert.deepEqual(read('18 LPA, ₹6 lakh variable pay (up to ₹6 lakh)'), [18 * LAKH, 18 * LAKH, 'INR', 'year']);
  const report = '# Acme\n\n## D) Comp\n\n- Posted range: ₹18-24 LPA (minimum ₹18,00,000, maximum ₹24,00,000)\n\n## E) Plan\n';
  const { fields } = compFromReport(report);
  assert.deepEqual([fields.comp_min, fields.comp_max], [18 * LAKH, 24 * LAKH]);
});

test('the month label of a salary given twice goes with its figure', () => {
  for (const text of [
    'Monthly salary: ₹150000-₹200000 per month (18-24 LPA)', 'Salary (monthly): ₹1.5-2 lakh (18-24 LPA)',
    'Salary per month: ₹1.5-2 lakh / 18-24 LPA', 'Monthly CTC ₹1.5-2 lakh per month, i.e. ₹18-24 LPA',
    'Monthly salary per month: ₹150000-₹200000 (18-24 LPA)', 'Monthly pay, paid per month: ₹1.5-2 lakh (18-24 LPA)',
  ]) assert.deepEqual(read(text), [18 * LAKH, 24 * LAKH, 'INR', 'year'], text);
  assert.deepEqual(read('₹1.5 lakh monthly + ₹1 lakh joining bonus'), [18 * LAKH, 18 * LAKH, 'INR', 'year']);
});

test('an extra worth as much as the salary is not the salary', () => {
  for (const text of [
    'Up to ₹18,00,000 joining bonus; salary ₹18 LPA (₹18,00,000)', 'Up to ₹18 lakh joining bonus; CTC ₹18 lakh (₹18,00,000)',
    '₹18 LPA (₹18,00,000), ₹18,00,000 health insurance', '18 LPA + ₹2,00,000 variable',
  ]) assert.deepEqual(read(text), [18 * LAKH, 18 * LAKH, 'INR', 'year'], text);
});

test('a market figure on the line does not replace the posted range', () => {
  const of = (line) => compFromReport(`# Acme\n\n## D) Comp\n\n- ${line}\n\n## E) Plan\n`).fields;
  for (const line of [
    'Posted range: ₹150000-₹200000 per month; market: ₹18-24 LPA', 'Market ₹1.5-2 lakh per month; posted range ₹18-24 LPA',
  ]) assert.deepEqual([of(line).comp_min, of(line).comp_max], [18 * LAKH, 24 * LAKH], line);
  const { comp_min: min, comp_max: max } = of('Posted range ₹10-12 lakh; market ₹18-24 LPA');
  assert.deepEqual([min, max], [10 * LAKH, 12 * LAKH]);
});

test('a range that is no extra stays', () => {
  assert.deepEqual(read('Pune: ₹18-24 lakh; Bengaluru salary: ₹30-40 lakh'), [18 * LAKH, 40 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('₹18,00,000 - ₹18 lakh'), [18 * LAKH, 18 * LAKH, 'INR', 'year']);
});

test('a report range with a long dash is read, in any currency', () => {
  const report = '# Acme\n\n## D) Comp\n\n- Posted range: $120,000 – $150,000 per year\n\n## E) Plan\n';
  const { fields, evidence } = compFromReport(report);
  assert.deepEqual([fields.comp_min, fields.comp_max, fields.comp_currency], [120_000, 150_000, 'USD']);
  assert.deepEqual(evidence, ['- Posted range: $120,000 – $150,000 per year']);
});

test('a company figure in crore does not hide the posted range', () => {
  const report = '# Acme\n\n## D) Comp\n\n- Raised ₹50 crore in 2025. Posted range: ₹18-24 LPA.\n\n## E) Plan\n';
  assert.equal(compFromReport(report).fields.comp_min, 18 * LAKH);
});

test('long text without a figure stays linear', () => {
  const started = Date.now();
  parseCompText(`₹18 lakh ${'1 '.repeat(30_000)}`);
  parseCompText(`${'12 - '.repeat(20_000)}LPA`);
  parseCompText(`18 LPA 1${' 000'.repeat(30_000)}`);
  assert.ok(Date.now() - started < 3000);
});

test('deals, budgets and targets in lakh do not join or replace the posted pay', () => {
  for (const text of [
    '₹18,00,000 per annum, manage budgets of ₹2-5 crore', 'Ticket size ₹50 lakh - ₹2 crore. Salary: ₹18,00,000',
    '₹18,00,000 CTC; close ₹10-50 lakh deals', '₹18,00,000 per annum, sales target of ₹20 lakh per quarter',
    '₹18,00,000 CTC + education assistance ₹2 lakh per year', '₹18,00,000 CTC; loans up to ₹25 lakh per year',
  ]) assert.deepEqual(read(text), [18 * LAKH, 18 * LAKH, 'INR', 'year'], text);
  assert.deepEqual(read('₹12-15 lakh contract'), [12 * LAKH, 15 * LAKH, 'INR', 'year']);
  assert.deepEqual(read('₹18-24 lakhs joining: immediate'), [18 * LAKH, 24 * LAKH, 'INR', 'year']);
});

test('an extra is compared with a year of monthly pay in full rupees', () => {
  for (const text of ['₹150000-₹200000 per month, ₹3-4 lakh performance pay', '₹3-4 lakh performance pay + ₹1,50,000 - ₹2,00,000 per month']) {
    assert.deepEqual(read(text), [18 * LAKH, 24 * LAKH, 'INR', 'year'], text);
  }
});
