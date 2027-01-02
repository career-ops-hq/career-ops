import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, compensationPeriod, parseAnnualCompensation } from '../providers/_salary-text.mjs';
const mid = (raw) => parseAmount(raw)?.mid ?? null;
test('an annual figure paid monthly keeps its annual period and amount', () => {
  assert.equal(compensationPeriod('$100,000 a year, paid monthly'), 'annual');
  assert.equal(mid('$100,000 a year, paid monthly'), 100000);
  assert.equal(compensationPeriod('£45,000 p.a. paid monthly'), 'annual');
  assert.equal(mid('£45,000 p.a. paid monthly'), 45000);
});
test('a per-year figure with a payroll cadence note parses as annual', () => {
  assert.equal(mid('$60,000 per year, paid monthly'), 60000);
  assert.equal(mid('$52,000 a year, paid weekly'), 52000);
  assert.equal(mid('$45,000 p.a. paid hourly'), 45000);
});
test('paid monthly with no annual marker is still monthly pay', () => {
  assert.equal(compensationPeriod('$4,000 paid monthly'), 'monthly');
  assert.equal(parseAmount('$4,000 paid monthly'), null);
});
test('an explicit monthly rate still beats a weak yearly hint', () => {
  assert.equal(compensationPeriod('£2,500 a month, reviewed twice a year'), 'monthly');
  assert.equal(parseAmount('£2,500 a month'), null);
});
test('a mixed-period range is not made annual by a trailing paid cadence', () => {
  assert.equal(parseAmount('$80,000/yr - $100 paid hourly'), null);
  assert.equal(parseAnnualCompensation('$80,000/yr - $100 paid hourly'), null);
});
test('a review-timing phrase does not beat paid monthly', () => {
  assert.equal(compensationPeriod('$4,000 (reviewed twice a year; paid monthly)'), 'monthly');
  assert.equal(parseAmount('$4,000 (reviewed twice a year; paid monthly)'), null);
  assert.equal(parseAnnualCompensation('$4,000 (reviewed twice a year; paid monthly)'), null);
});
test('a multiword review frequency does not beat paid monthly', () => {
  for (const phrase of ['reviewed two times a year', 'reviewed several times a year', 'reviewed three times a year', 'reviewed two times per year']) {
    const raw = `$4,000 (${phrase}; paid monthly)`;
    assert.equal(compensationPeriod(raw), 'monthly', raw);
    assert.equal(parseAmount(raw), null, raw);
    assert.equal(parseAnnualCompensation(raw), null, raw);
  }
  const hourly = '$25 (reviewed several times a year; paid hourly)';
  assert.equal(compensationPeriod(hourly), 'hourly');
  assert.equal(parseAmount(hourly), null);
  assert.equal(parseAnnualCompensation(hourly), null);
});
test('an annual label before the amount keeps a trailing paid cadence from erasing it', () => {
  assert.equal(compensationPeriod('Annual salary: $100,000, paid monthly'), 'annual');
  assert.equal(mid('Annual salary: $100,000, paid monthly'), 100000);
  assert.equal(parseAnnualCompensation('Annual salary: $100,000, paid monthly')?.mid, 100000);
});
test('hyphenated payout cadences after an annual salary keep it annual', () => {
  for (const cadence of ['bi-weekly', 'biweekly', 'semi-monthly', 'semimonthly']) {
    const raw = `$100,000 a year, paid ${cadence}`;
    assert.equal(compensationPeriod(raw), 'annual', raw);
    assert.equal(mid(raw), 100000, raw);
  }
});
test('hyphenated payout cadences with no annual marker still name their own period', () => {
  assert.equal(compensationPeriod('$4,000 paid bi-weekly'), 'weekly');
  assert.equal(parseAmount('$4,000 paid bi-weekly'), null);
  assert.equal(compensationPeriod('$4,000 paid semi-monthly'), 'monthly');
  assert.equal(parseAmount('$4,000 paid semi-monthly'), null);
});
test('an earlier payout note does not override p.a. in a note', () => {
  assert.equal(compensationPeriod('$100,000 (paid fortnightly; p.a.)'), 'annual');
  assert.equal(mid('$100,000 (paid fortnightly; p.a.)'), 100000);
  assert.equal(compensationPeriod('$100,000 (p.a.; paid fortnightly)'), 'annual');
  assert.equal(mid('$100,000 (p.a.; paid fortnightly)'), 100000);
});
test('a bonus paid later in the year does not beat an explicit paid monthly', () => {
  assert.equal(compensationPeriod('$4,000 paid monthly, bonus paid twice a year'), 'monthly');
  assert.equal(parseAmount('$4,000 paid monthly, bonus paid twice a year'), null);
});
test('a parenthetical paid per month with no annual marker is still monthly pay', () => {
  assert.equal(compensationPeriod('$4,000 (paid per month)'), 'monthly');
  assert.equal(parseAmount('$4,000 (paid per month)'), null);
  assert.equal(parseAnnualCompensation('$4,000 (paid per month)'), null);
  assert.equal(compensationPeriod('$100,000 a year, paid per month'), 'annual');
  assert.equal(mid('$100,000 a year, paid per month'), 100000);
});

test('a bonus-frequency note before the payout cadence does not turn pay annual', () => {
  const monthly = [
    '$4,000 (bonus paid twice a year; paid per month)',
    '$4,000 (two bonuses a year, paid monthly)',
  ];
  for (const raw of monthly) {
    assert.equal(compensationPeriod(raw), 'monthly', raw);
    assert.equal(parseAmount(raw), null, raw);
    assert.equal(parseAnnualCompensation(raw), null, raw);
  }
  const hourly = '$25 (bonus paid once a year; paid hourly)';
  assert.equal(compensationPeriod(hourly), 'hourly');
  assert.equal(parseAmount(hourly), null);
  assert.equal(parseAnnualCompensation(hourly), null);
  assert.equal(compensationPeriod('$100,000 a year, paid monthly'), 'annual');
  assert.equal(mid('$100,000 a year, paid monthly'), 100000);
});

test('a once-a-year salary payout with no bonus note stays annual', () => {
  assert.equal(compensationPeriod('$100,000 (paid once a year)'), 'annual');
  assert.equal(mid('$100,000 (paid once a year)'), 100000);
  assert.equal(parseAnnualCompensation('$100,000 (paid once a year)')?.mid, 100000);
});

test('an earlier monthly rate beats a later payout note with p.a.', () => {
  assert.equal(compensationPeriod('$4,000 a month (paid weekly; p.a.)'), 'monthly');
  assert.equal(parseAmount('$4,000 a month (paid weekly; p.a.)'), null);
  assert.equal(parseAnnualCompensation('$4,000 a month (paid weekly; p.a.)'), null);
  assert.equal(compensationPeriod('$100,000 (paid weekly; p.a.)'), 'annual');
  assert.equal(mid('$100,000 (paid weekly; p.a.)'), 100000);
});

test('a tenure note does not override paid monthly', () => {
  for (const raw of [
    '$4,000 (after a year of service; paid monthly)',
    '$4,000 (after one year; paid monthly)',
    '$4,000 (1 year of service; paid monthly)',
  ]) {
    assert.equal(compensationPeriod(raw), 'monthly', raw);
    assert.equal(parseAmount(raw), null, raw);
    assert.equal(parseAnnualCompensation(raw), null, raw);
  }
});

test('an explicitly annual figure with paid monthly stays annual', () => {
  assert.equal(compensationPeriod('$100,000 a year, paid monthly'), 'annual');
  assert.equal(mid('$100,000 a year, paid monthly'), 100000);
  assert.equal(parseAnnualCompensation('$100,000 a year, paid monthly')?.mid, 100000);
  assert.equal(compensationPeriod('$100,000 a year, after a year of service, paid monthly'), 'annual');
});

test('a work schedule does not override paid monthly', () => {
  for (const schedule of ['40 hours/week', '40 hours per week', '8 hours daily', '37.5 hours per week', '35h/Woche']) {
    const raw = `$4,000 paid monthly, ${schedule}`;
    assert.equal(compensationPeriod(raw), 'monthly', raw);
    assert.equal(parseAnnualCompensation(raw), null, raw);
  }
  assert.equal(compensationPeriod('$25/hour'), 'hourly');
  assert.equal(compensationPeriod('$25 per hour'), 'hourly');
  assert.equal(compensationPeriod('$1,000 a week'), 'weekly');
});

test('leave-frequency notes do not override the stated pay rate', () => {
  for (const [raw, period] of [
    ['£4,000 (five weeks holiday a year; paid monthly)', 'monthly'],
    ['£4,000 (25 days holiday a year; paid monthly)', 'monthly'],
    ['£4,000 (30 days vacation per year; paid monthly)', 'monthly'],
    ['£4,000 (20 days paid leave a year; paid hourly)', 'hourly'],
    ['£4,000 (vacation of 4 weeks a year; paid monthly)', 'monthly'],
  ]) {
    assert.equal(compensationPeriod(raw), period, raw);
    assert.equal(parseAmount(raw), null, raw);
    assert.equal(parseAnnualCompensation(raw), null, raw);
  }
  assert.equal(compensationPeriod('$100,000 a year, paid monthly'), 'annual');
  assert.equal(mid('$100,000 a year, paid monthly'), 100000);
});


test('leave-frequency cleanup does not cross a salary amount', () => {
  for (const raw of [
    'Paid leave, \u00a350,000 a year',
    '25 days holiday, \u00a345,000 per year',
    'Paid leave, 50,000 a year',
    'Paid leave, 50000 a year',
  ]) {
    assert.equal(compensationPeriod(raw), 'annual', raw);
  }
  assert.equal(compensationPeriod('\u00a350,000 a year, 25 days holiday a year'), 'annual');
});

test('other yearly notes do not turn monthly pay into annual pay', () => {
  for (const raw of [
    '£4,000 (pay rise once a year; paid monthly)',
    '£4,000 (one week off a year; paid monthly)',
    '£4,000 (13th salary once a year; paid monthly)',
  ]) {
    assert.equal(compensationPeriod(raw), 'monthly', raw);
    assert.equal(parseAmount(raw), null, raw);
    assert.equal(parseAnnualCompensation(raw), null, raw);
  }
  assert.equal(compensationPeriod('$100,000 a year, paid monthly'), 'annual');
  assert.equal(mid('$100,000 a year, paid monthly'), 100000);
  assert.equal(compensationPeriod('$100,000 (paid once a year)'), 'annual');
  assert.equal(mid('$100,000 (paid once a year)'), 100000);
});


test('a comma-separated salary after a leave label keeps its annual marker', () => {
  assert.equal(compensationPeriod('Paid leave, salary: 50 k a year'), 'annual');
  assert.equal(mid('Paid leave, salary: 50 k a year'), 50000);
  assert.equal(parseAnnualCompensation('Paid leave, salary: 50 k a year')?.mid, 50000);
});

test('a year in a paid-leave note does not hide a paid monthly cadence', () => {
  const raw = '$4,000 (with paid leave, paid monthly for a year)';
  assert.equal(compensationPeriod(raw), 'monthly');
  assert.equal(parseAmount(raw), null);
  assert.equal(parseAnnualCompensation(raw), null);
});

test('a comma-separated leave allowance does not hide a paid monthly cadence', () => {
  for (const raw of [
    '£4,000 (paid leave, four weeks a year; paid monthly)',
    '£4,000 (paid leave: four weeks a year; paid monthly)',
  ]) {
    assert.equal(compensationPeriod(raw), 'monthly', raw);
    assert.equal(parseAmount(raw), null, raw);
    assert.equal(parseAnnualCompensation(raw), null, raw);
  }
  assert.equal(compensationPeriod('Paid leave, salary: 50 k a year'), 'annual');
  assert.equal(mid('Paid leave, salary: 50 k a year'), 50000);
});
