// parseCompText reads thousands/decimal separators the way the shared salary
// reader does, and the bi-weekly and semi-monthly pay periods.
// Run: node --test tests/comp-fields-locale-periods.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';

const range = (text) => {
  const r = parseCompText(text);
  return r && [r.min, r.max, r.currency, r.period];
};

test('a dot-grouped European range is a yearly figure, not an hourly rate of 80', () => {
  assert.deepEqual(range('€80.000 - €100.000'), [80000, 100000, 'EUR', 'year']);
  assert.deepEqual(range('80.000 - 100.000 EUR'), [80000, 100000, 'EUR', 'year']);
  assert.deepEqual(range('€1.200.000'), [1200000, 1200000, 'EUR', 'year']);
});

test('a decimal comma keeps its cents and a dot-and-comma figure reads both', () => {
  assert.deepEqual(range('€45,50 per hour'), [45.5, 45.5, 'EUR', 'hour']);
  assert.deepEqual(range('€80.000,50'), [80000.5, 80000.5, 'EUR', 'year']);
  assert.deepEqual(range('$100,000.50'), [100000.5, 100000.5, 'USD', 'year']);
});

test('Swiss apostrophes and currency-adjacent spaces group thousands', () => {
  assert.deepEqual(range("CHF 120'000"), [120000, 120000, 'CHF', 'year']);
  assert.deepEqual(range("CHF 110\u2019000 - CHF 130\u2019000"), [110000, 130000, 'CHF', 'year']);
  assert.deepEqual(range('$ 120 000'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('120 000 EUR'), [120000, 120000, 'EUR', 'year']);
});

test('a space away from any currency mark is not a thousands group', () => {
  // "5 100" must not become 5100 and make a second figure. CodeRabbit on #8815:
  // this test had only a comment, so it passed whatever the parser returned.
  assert.deepEqual(range('$1,000 - 5 100 people'), [1000, 1000, 'USD', 'year']);
});

test('existing US shapes are unchanged', () => {
  assert.deepEqual(range('$120,000 - $150,000 per year'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('$120k-$150k'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('$30.00-$35.00'), [30, 35, 'USD', 'hour']);
  assert.deepEqual(range('$17.25 hourly - $28 hourly'), [17.25, 28, 'USD', 'hour']);
});

test('bi-weekly and semi-monthly pay are annualised x26 and x24', () => {
  assert.deepEqual(range('$4,000 biweekly'), [104000, 104000, 'USD', 'year']);
  assert.deepEqual(range('$3,000 - $3,500 bi-weekly'), [78000, 91000, 'USD', 'year']);
  assert.deepEqual(range('$2,000 every two weeks'), [52000, 52000, 'USD', 'year']);
  assert.deepEqual(range('£1,500 fortnightly'), [39000, 39000, 'GBP', 'year']);
  assert.deepEqual(range('$5,000 semi-monthly'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('$5,000 twice a month'), [120000, 120000, 'USD', 'year']);
});

test('weekly and monthly figures keep their own factor', () => {
  assert.deepEqual(range('$1,000 per week'), [52000, 52000, 'USD', 'year']);
  assert.deepEqual(range('$8,000/month'), [96000, 96000, 'USD', 'year']);
});

test('a payroll word does not override the period the figure states', () => {
  assert.deepEqual(range('Paid biweekly, $104,000/year'), [104000, 104000, 'USD', 'year']);
  assert.deepEqual(range('Paid bi-weekly: $104,000 per year'), [104000, 104000, 'USD', 'year']);
  assert.deepEqual(range('Paid monthly. $120,000/year'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('$104,000 per year, paid biweekly'), [104000, 104000, 'USD', 'year']);
  assert.deepEqual(range('Paid semi-monthly, $120,000 per year'), [120000, 120000, 'USD', 'year']);
});

test('a payroll word still sets the period when nothing else names one', () => {
  assert.deepEqual(range('Paid biweekly $4,000'), [104000, 104000, 'USD', 'year']);
  assert.deepEqual(range('Paid bi-weekly: $4,000'), [104000, 104000, 'USD', 'year']);
  assert.deepEqual(range('$4,000 biweekly'), [104000, 104000, 'USD', 'year']);
});

test('a space-grouped range names its currency once and groups both bounds', () => {
  assert.deepEqual(range('120 000 - 150 000 EUR'), [120000, 150000, 'EUR', 'year']);
  assert.deepEqual(range('120 000 to 150 000 EUR'), [120000, 150000, 'EUR', 'year']);
  assert.deepEqual(range('$120 000 - 150 000'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('€80 000 - 100 000'), [80000, 100000, 'EUR', 'year']);
});

test('unrelated space-separated numbers are not joined', () => {
  assert.deepEqual(range('Level 5 100 people, 120 000 EUR'), [120000, 120000, 'EUR', 'year']);
});

test('"annual reviews" names a cycle, not the period of a monthly figure', () => {
  assert.deepEqual(range('Paid monthly: $8,000 (annual reviews)'), [96000, 96000, 'USD', 'year']);
  assert.deepEqual(range('Paid monthly: $8,000 with an annual bonus'), [96000, 96000, 'USD', 'year']);
  assert.deepEqual(range('$8,000 per month, annual raises'), [96000, 96000, 'USD', 'year']);
  // payroll wording beside a stated annual figure stays annual
  assert.deepEqual(range('Paid biweekly, $104,000/year'), [104000, 104000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 annual salary, paid monthly'), [120000, 120000, 'USD', 'year']);
});

test('"annual" before a pay descriptor stays an annual cue; only a separate cycle is skipped', () => {
  assert.deepEqual(range('$120,000 annual performance-based salary, paid monthly'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 annual merit-based pay, paid monthly'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 annual bonus-eligible salary, paid monthly'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('$120,000/year'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('Paid monthly: $8,000 (annual reviews)'), [96000, 96000, 'USD', 'year']);
});

test('a qualifier between "annual" and the cycle noun still names a cycle', () => {
  assert.deepEqual(range('Paid monthly: $8,000 with annual performance reviews'), [96000, 96000, 'USD', 'year']);
  assert.deepEqual(range('$8,000 per month, annual salary reviews in December'), [96000, 96000, 'USD', 'year']);
  // the qualifier alone does not make "annual" a cycle word
  assert.deepEqual(range('$150,000 annual performance-based salary, paid monthly'), [150000, 150000, 'USD', 'year']);
});

test('a payroll word does not multiply a figure too large for one payday', () => {
  for (const cadence of ['twice a month', 'semi-monthly', 'biweekly', 'every two weeks', 'monthly', 'weekly', 'daily', 'hourly']) {
    assert.deepEqual(range(`$120K - $150K, paid ${cadence}`), [120000, 150000, 'USD', 'year'], cadence);
  }
  assert.deepEqual(range('$120-150K; paid biweekly'), [120000, 150000, 'USD', 'year']);
  assert.deepEqual(range('Paid monthly: $120,000'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('£25,000, paid monthly'), [25000, 25000, 'GBP', 'year']);
  assert.deepEqual(range('Up to $150,000, paid biweekly'), [null, 150000, 'USD', 'year']);
  // The figure is stored as posted, so no payday period is stored beside it.
  assert.equal(parseCompText('$120K - $150K, paid twice a month').statedPeriod, null);
});

test('the payday limit is $20,000, and the lowest figure decides', () => {
  assert.deepEqual(range('$20,000, paid monthly'), [20000, 20000, 'USD', 'year']);
  assert.deepEqual(range('$19,999, paid monthly'), [239988, 239988, 'USD', 'year']);
  assert.deepEqual(range('$15,000 - $25,000, paid monthly'), [180000, 300000, 'USD', 'year']);
  assert.deepEqual(range('$5,000 - $6,000, paid twice a month'), [120000, 144000, 'USD', 'year']);
  // A period stated for the figure itself counts at any size.
  assert.deepEqual(range('$30,000 per month, paid biweekly'), [360000, 360000, 'USD', 'year']);
  assert.deepEqual(range('Pay per month: $22,000 - $28,000'), [264000, 336000, 'USD', 'year']);
  for (const text of ['$25,000 paid per month', '$25,000 pay /month', 'Pay a month: $25,000']) {
    assert.deepEqual(range(text), [300000, 300000, 'USD', 'year'], text);
  }
  assert.equal(parseCompText('$120,000, paid annually').statedPeriod, 'year');
});

test('"Pay per month" before the figure keeps it monthly when the payday limit drops the schedule', () => {
  for (const schedule of ['Paid monthly', 'Paid biweekly', 'Paid twice a month']) {
    for (const text of [`${schedule}. Pay per month: $25,000`, `Pay per month: $25,000. ${schedule}.`, `${schedule}. Pay /month USD 25k`, `${schedule}. Pay per month: $25,000.00`]) {
      const r = parseCompText(text);
      assert.deepEqual([r.min, r.max, r.statedPeriod], [300000, 300000, 'month'], text);
    }
  }
  // A month named for another payment, or for the payroll, is not the figure's.
  for (const other of [
    'Commission is paid per month.', 'Car allowance paid per month: $500', 'Attendance pay per month: $500.00',
    'Housing allowance of $1,500 payable per month.', 'Paid a month in arrears.', '2 payments per month.',
  ]) {
    const r = parseCompText(`$120,000 - $150,000, paid biweekly. ${other}`);
    assert.deepEqual([r.min, r.max, r.statedPeriod], [120000, 150000, null], other);
  }
});

test('the payday limit follows the currency', () => {
  assert.deepEqual(range('INR 150,000, paid monthly'), [1800000, 1800000, 'INR', 'year']);
  assert.deepEqual(range('INR 2,500,000, paid monthly'), [2500000, 2500000, 'INR', 'year']);
  assert.deepEqual(range('JPY 400,000, paid monthly'), [4800000, 4800000, 'JPY', 'year']);
  assert.deepEqual(range('JPY 8,000,000, paid monthly'), [8000000, 8000000, 'JPY', 'year']);
  assert.deepEqual(range('¥400,000, paid monthly'), [4800000, 4800000, 'JPY', 'year']);
  assert.deepEqual(range('HUF 800,000, paid monthly'), [9600000, 9600000, 'HUF', 'year']);
  // A currency with no known rate, or two codes, keeps the payroll word as the period.
  for (const pay of ['NT$60,000', 'TWD $60,000', 'COP $5,000,000']) {
    const month = Number(pay.replace(/\D/g, ''));
    assert.equal(parseCompText(`${pay}, paid monthly`).min, month * 12, pay);
  }
  assert.equal(parseCompText('USD 25,000, paid monthly to CAD accounts').min, 300000);
});

test('"a day" beside a payroll cadence keeps the stated daily period', () => {
  assert.deepEqual(range('$500 a day, paid biweekly'), [130000, 130000, 'USD', 'year']);
  // no stated amount period: the payroll cadence is the period
  assert.deepEqual(range('$4,000 biweekly'), [104000, 104000, 'USD', 'year']);
});

test('an ISO code before a space-grouped range groups both bounds', () => {
  assert.deepEqual(range('EUR 120 000 - 150 000'), [120000, 150000, 'EUR', 'year']);
  assert.deepEqual(range('CHF 110 000 - 130 000'), [110000, 130000, 'CHF', 'year']);
  assert.deepEqual(range('USD 90 000 - 110 000'), [90000, 110000, 'USD', 'year']);
});

test('a bonus named after the salary keeps the annual cue', () => {
  // CodeRabbit on #8815: the qualifier scan ran through "salary plus" to reach
  // "bonus", so "annual" was dropped and a yearly figure read as monthly.
  assert.deepEqual(range('$120,000 annual salary plus bonus, paid monthly'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 annual salary and bonus, paid monthly'), [120000, 120000, 'USD', 'year']);
  // A cycle phrase still names the cycle, not the figure's period.
  assert.deepEqual(range('Paid monthly: $8,000 (annual reviews)'), [96000, 96000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 annual performance-based salary, paid monthly'), [120000, 120000, 'USD', 'year']);
});

test('"a week" beside a payroll cadence keeps the stated weekly period', () => {
  // CodeRabbit on #8815: "a week" was not a period word, so the payroll cadence
  // won and a weekly figure was read as fortnightly.
  assert.deepEqual(range('$1,000 a week, paid biweekly'), [52000, 52000, 'USD', 'year']);
  // The cadence still decides when the figure states no period.
  assert.deepEqual(range('$4,000 biweekly'), [104000, 104000, 'USD', 'year']);
});

test('an ISO code after the figure keeps the money anchor', () => {
  // CodeRabbit on #8815: "1,000 USD a week" failed the anchor, so the payroll
  // cadence decided the period and a weekly figure read as fortnightly.
  assert.deepEqual(range('1,000 USD a week, paid biweekly'), [52000, 52000, 'USD', 'year']);
  assert.deepEqual(range('120,000 USD a year, paid biweekly'), [120000, 120000, 'USD', 'year']);
  // The cadence still decides when the figure states no period.
  assert.deepEqual(range('$4,000 biweekly'), [104000, 104000, 'USD', 'year']);
});

test('a review phrase joined by "and" still names the cycle', () => {
  // CodeRabbit on #8815: the conjunction guard stopped the scan before
  // "reviews", so a monthly figure with an annual review cycle read as yearly.
  assert.deepEqual(range('Paid monthly: $8,000 (annual compensation and performance reviews)'), [96000, 96000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 annual salary plus bonus, paid monthly'), [120000, 120000, 'USD', 'year']);
});

test('a trailing sign after a space-grouped figure is still money', () => {
  // CodeRabbit on #8815: the sign rule moved the symbol in front of the last
  // group only, so "120 000 €" became "120 €000" and read as no amount at all.
  assert.deepEqual(range('120 000 €'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('120 000 € - 150 000 €'), [120000, 150000, 'EUR', 'year']);
  // A sign set against the next figure is that figure's own, as before.
  assert.deepEqual(range('London NW10 £22,000'), [22000, 22000, 'GBP', 'year']);
});

test('"with" ends the salary phrase, so the annual cue still describes the salary', () => {
  // CodeRabbit on #8815: "salary with raises" was read as one review phrase.
  assert.deepEqual(range('$120,000 annual salary with raises, paid monthly'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('Paid monthly: $8,000 (annual compensation and performance reviews)'), [96000, 96000, 'USD', 'year']);
});

test('three qualifiers still reach the bonus', () => {
  // CodeRabbit on #8815: the bonus exclusion had been narrowed to two words.
  assert.deepEqual(range('Paid monthly: $8,000 with an annual discretionary performance-based cash bonus'), [96000, 96000, 'USD', 'year']);
});

test('a salary followed by an excluded bonus keeps the annual cue', () => {
  // CodeRabbit on #8815: the bonus scan ran through "base salary excluding".
  assert.deepEqual(range('$120,000 annual base salary excluding bonus, paid monthly'), [120000, 120000, 'USD', 'year']);
  assert.deepEqual(range('Paid monthly: $8,000 with an annual discretionary performance-based cash bonus'), [96000, 96000, 'USD', 'year']);
});

test('whitespace and a short leading group still belong to the figure', () => {
  // CodeRabbit on #8815: a tab stopped the walk, and a one- or two-digit leading
  // group was left behind.
  assert.deepEqual(range('120000	€'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('40	k€'), [40000, 40000, 'EUR', 'year']);
  assert.deepEqual(range('80 000 €'), [80000, 80000, 'EUR', 'year']);
  assert.deepEqual(range('1 200 000 €'), [1200000, 1200000, 'EUR', 'year']);
});

test('a hyphenated bonus qualifier still names the cycle', () => {
  // CodeRabbit on #8815: "salary-linked" was read as the salary word.
  assert.deepEqual(range('Paid monthly: $8,000 with an annual salary-linked bonus'), [96000, 96000, 'USD', 'year']);
  assert.deepEqual(range('$120,000 annual base salary excluding bonus, paid monthly'), [120000, 120000, 'USD', 'year']);
});

test('a figure next to an identifier keeps its own digits', () => {
  // CodeRabbit on #8815: the walk took the "5" of "L5" into the figure.
  assert.deepEqual(range('Grade L5 120 000 €'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('80 000 €'), [80000, 80000, 'EUR', 'year']);
  assert.deepEqual(range('1 200 000 €'), [1200000, 1200000, 'EUR', 'year']);
  // The ISO-suffixed rule reads the same figure, and it had no boundary at all.
  assert.deepEqual(range('Grade L5 120 000 EUR'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('Grade L5 120 000 - 150 000 EUR'), [120000, 150000, 'EUR', 'year']);
  // A code inside a word is part of that word, not a currency to keep, and the
  // figure behind such an identifier is not swallowed into it.
  assert.deepEqual(range('Grade NEUR5 120 000 €'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('Grade NEUR5 120 000 EUR'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('REF ABC12 120 000 EUR'), [120000, 120000, 'EUR', 'year']);
  // A code inside a non-Latin word is the same, and a combining mark is part of
  // the word it sits in: "编号EUR1500" and "कर्मचारीEUR1500" are identifiers, so
  // the figure after them is the one that counts (CodeRabbit on #8815).
  assert.deepEqual(range('编号EUR1500; €120000'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('कर्मचारीEUR1500; €120000'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('कर्मचारीEUR5 120 000 €'), [120000, 120000, 'EUR', 'year']);
  assert.deepEqual(range('कर्मचारी5 120 000 EUR'), [120000, 120000, 'EUR', 'year']);
});

test('a currency code flush against its figure keeps the sign in front of it', () => {
  // CodeRabbit on #8815: the identifier boundary stopped the walk inside the
  // figure, so "EUR80 000 €" moved the sign to "EUR80 €000" and read nothing.
  assert.deepEqual(range('EUR80 000 €'), [80000, 80000, 'EUR', 'year']);
  assert.deepEqual(range('EUR 80 000 €'), [80000, 80000, 'EUR', 'year']);
  assert.deepEqual(range('CHF120 000 CHF'), [120000, 120000, 'CHF', 'year']);
  // The same code with no space at all is separated before grouping.
  assert.deepEqual(range('CHF120000'), [120000, 120000, 'CHF', 'year']);
});
