// India's annual-pay notation (LPA, lakh, crore) in lib/comp-fields.mjs.
// Run: node --test tests/comp-fields-indian-units.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText, compFromReport, expandIndianUnits } from '../lib/comp-fields.mjs';

test('LPA is an annual figure in rupees, not an hourly rate', () => {
  const range = parseCompText('₹18-24 LPA');
  assert.deepEqual([range.min, range.max, range.currency, range.period], [1800000, 2400000, 'INR', 'year']);
  assert.equal(range.periodInferred, false);

  const enDash = parseCompText('₹18–24 LPA');
  assert.deepEqual([enDash.min, enDash.max, enDash.period], [1800000, 2400000, 'year']);
});

test('LPA, lakh, lac and crore each carry their own multiplier', () => {
  assert.deepEqual([parseCompText('25 LPA').min, parseCompText('25 LPA').max], [2500000, 2500000]);
  assert.equal(parseCompText('18.5 LPA').min, 1850000);
  assert.equal(parseCompText('18-24 lakhs per annum').min, 1800000);
  assert.equal(parseCompText('12 Lacs').min, 1200000);
  assert.deepEqual([parseCompText('₹1.2 - 1.6 Cr').min, parseCompText('₹1.2 - 1.6 Cr').max], [12000000, 16000000]);
  assert.deepEqual([parseCompText('₹1.2 Cr - ₹1.6 Cr').min, parseCompText('₹1.2 Cr - ₹1.6 Cr').max], [12000000, 16000000]);
});

test('the notation is read with or without a currency prefix', () => {
  for (const text of ['CTC 18 LPA', 'INR 18-24 LPA', 'Rs 18-24 LPA', '18-24 LPA']) {
    const parsed = parseCompText(text);
    assert.equal(parsed.currency, 'INR', text);
    assert.equal(parsed.period, 'year', text);
    assert.equal(parsed.min >= 1800000, true, text);
  }
});

test('a single LPA figure keeps its up-to and floor-only readings', () => {
  const upTo = parseCompText('Up to 30 LPA');
  assert.deepEqual([upTo.min, upTo.max, upTo.upTo], [null, 3000000, true]);
  const floor = parseCompText('From 12 LPA');
  assert.deepEqual([floor.min, floor.max, floor.floorOnly], [1200000, null, true]);
});

test('LPA bands collapse to the widest range', () => {
  const bands = parseCompText('18-24 LPA; 30-40 LPA');
  assert.deepEqual([bands.min, bands.max, bands.bands], [1800000, 4000000, 2]);
});

test('a lakh figure and a crore figure in one line are not scaled by one unit', () => {
  assert.equal(parseCompText('18 LPA - 1.5 Cr'), null);
});

test('text without the notation parses exactly as before', () => {
  const hourly = parseCompText('$30-$35');
  assert.deepEqual([hourly.min, hourly.max, hourly.period, hourly.periodInferred], [30, 35, 'hour', true]);
  const explicitHourly = parseCompText('₹18-24 per hour');
  assert.deepEqual([explicitHourly.min, explicitHourly.max, explicitHourly.period], [18, 24, 'hour']);
  const monthly = parseCompText('₹50,000 - ₹70,000 per month');
  assert.deepEqual([monthly.min, monthly.max, monthly.period], [600000, 840000, 'year']);
  const grouped = parseCompText('₹12,00,000 - ₹18,00,000 per annum');
  assert.deepEqual([grouped.min, grouped.max, grouped.currency], [1200000, 1800000, 'INR']);
  const usd = parseCompText('USD 150,000 - 180,000 per year');
  assert.deepEqual([usd.min, usd.max, usd.currency, usd.period], [150000, 180000, 'USD', 'year']);
});

test('only the figures the unit follows are scaled', () => {
  assert.equal(expandIndianUnits('₹18-24 LPA'), '₹1800000 - ₹2400000 per year');
  assert.equal(expandIndianUnits('nothing to expand here'), 'nothing to expand here');
});

test('the spelled-out crore units read like Cr', () => {
  for (const text of ['₹1.2 - 1.6 crore', '₹1.2 - 1.6 crores', '1.2-1.6 crore per annum']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [12000000, 16000000, 'INR', 'year'], text);
  }
});

test('a range that repeats the currency on both bounds is one range', () => {
  const parsed = parseCompText('₹18 - ₹24 LPA');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [1800000, 2400000, 'INR', 'year']);
});

test('a monthly payroll note does not turn an annual LPA figure into a monthly one', () => {
  const range = parseCompText('18-24 LPA, paid monthly');
  assert.deepEqual([range.min, range.max, range.period], [1800000, 2400000, 'year']);
  const single = parseCompText('24 LPA, paid monthly');
  assert.deepEqual([single.min, single.max, single.period], [2400000, 2400000, 'year']);
  assert.equal(expandIndianUnits('18-24 LPA, paid monthly'), '₹1800000 - ₹2400000 per year, paid monthly');
});

test('a lakh figure already marked per annum is not marked twice', () => {
  assert.equal(expandIndianUnits('18-24 lakhs per annum'), '₹1800000 - ₹2400000 per year');
  assert.equal(parseCompText('18-24 lakhs per annum').min, 1800000);
});

test('a lakh figure and a crore figure in one range are not scaled by one unit', () => {
  assert.equal(parseCompText('18 LPA - 1.5 Cr'), null);
  assert.equal(parseCompText('₹0.5Cr - ₹90 LPA'), null);
  assert.equal(parseCompText('₹80 lakh - ₹1.2 crore'), null);
});

test('a payroll word before the figure does not make an annual LPA band monthly', () => {
  const range = parseCompText('Monthly payroll: 18-24 LPA');
  assert.deepEqual([range.min, range.max, range.period], [1800000, 2400000, 'year']);
  const single = parseCompText('Monthly payroll: 24 LPA');
  assert.deepEqual([single.min, single.max, single.period], [2400000, 2400000, 'year']);
});

test('a report that states pay in LPA gets real comp fields', () => {
  const md = `# Evaluation: Senior Backend Engineer at Acme

## D) Comp

- Posted range: ₹18-24 LPA.
`;
  const { status, fields } = compFromReport(md);
  assert.equal(status, 'parsed');
  assert.deepEqual(
    [fields.comp_min, fields.comp_max, fields.comp_currency, fields.comp_period, fields.comp_source],
    [1800000, 2400000, 'INR', 'year', 'jd_stated'],
  );
});

// CodeRabbit on #8957: the gate used \b, which cannot sit between a digit and a
// letter, so a unit written joined to its figure was never expanded - and the
// lakh guard missed it too, so a mixed-unit range slipped past the check.
test('a unit written joined to its figure is expanded too', () => {
  assert.equal(expandIndianUnits('₹18-24LPA'), '₹1800000 - ₹2400000 per year');
  const range = parseCompText('₹18-24LPA');
  assert.deepEqual([range.min, range.max, range.currency, range.period], [1800000, 2400000, 'INR', 'year']);
  const crore = parseCompText('₹1.2Cr');
  assert.deepEqual([crore.min, crore.max, crore.currency, crore.period], [12000000, 12000000, 'INR', 'year']);
  assert.equal(parseCompText('₹0.5Cr - ₹90LPA'), null);
});

// CodeRabbit on #8957: the rewrite stamped ₹ on every figure, so a posting that
// wrote "$18-24 lakh" was stored as rupees. The currency the text names wins.
test('a dollar figure before lakh keeps its dollars', () => {
  assert.equal(expandIndianUnits('$18-24 lakh'), '$1800000 - $2400000 per year');
  const symbol = parseCompText('$18-24 lakh');
  assert.deepEqual([symbol.min, symbol.max, symbol.currency, symbol.period], [1800000, 2400000, 'USD', 'year']);
  const code = parseCompText('USD 18-24 lakh');
  assert.deepEqual([code.min, code.max, code.currency], [1800000, 2400000, 'USD']);
});

// santifer on #8957: the annual period belongs to the band that says LPA, not to
// every band on the line. "₹50,000 - ₹70,000 per month (6-8.4 LPA)" is a monthly
// band annualised to 600000-840000 beside an LPA band of the same figures; it
// used to read as 50000-840000.
test('the annual period applies only to the band that states it', () => {
  const parsed = parseCompText('₹50,000 - ₹70,000 per month (6-8.4 LPA)');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period, parsed.bands], [600000, 840000, 'INR', 'year', 2]);
});

// santifer on #8957, optional: a label names the currency for the whole line, so
// the figures carry it even though it sits outside the range.
test('a currency named in the label reaches the figures', () => {
  assert.equal(expandIndianUnits('Salary ($): 18-24 lakh'), 'Salary ($): $1800000 - $2400000 per year');
  const parsed = parseCompText('Salary ($): 18-24 lakh');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [1800000, 2400000, 'USD', 'year']);
});

// CodeRabbit on #8957: a payroll phrase after the amount's own period must not
// re-scale it. The period that belongs to the amount is the one stated before the
// comma; "paid monthly" describes the payroll, not the figure.
test('a payroll phrase does not re-scale the amount', () => {
  const annual = parseCompText('Annual salary: £60,000-£70,000, paid monthly');
  assert.deepEqual([annual.min, annual.max, annual.currency, annual.period], [60000, 70000, 'GBP', 'year']);
  const hourly = parseCompText('$30 hourly - $35, paid monthly');
  assert.deepEqual([hourly.min, hourly.max, hourly.period], [30, 35, 'hour']);
});

// CodeRabbit on #8957: a band can state its period in brackets right after it.
// The clause lookup stopped at the "(", so the first band took the annual unit
// and read 50000 instead of 600000.
test('a bracketed period after the band belongs to it', () => {
  const parsed = parseCompText('₹50,000 - ₹70,000 (per month), equivalent to 6-8.4 LPA');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period, parsed.bands], [600000, 840000, 'INR', 'year', 2]);
});

// CodeRabbit on #8957: the same code written straight onto the figure, with no
// space. The boundary form needs a boundary after the code and a digit does not
// make one, so only the top bound scaled and the range read as a single figure.
test('an ISO code attached to each bound scales both figures', () => {
  assert.equal(expandIndianUnits('INR18-INR24 lakh'), '₹1800000 - ₹2400000 per year');
  const parsed = parseCompText('INR18-INR24 lakh');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [1800000, 2400000, 'INR', 'year']);
});

// CodeRabbit on #8957: a range can carry an ISO code on each bound. Only the
// second "USD" was a mark, so the lower figure was never scaled and the range
// collapsed to its top.
test('an ISO code on each bound scales both figures', () => {
  assert.equal(expandIndianUnits('USD 18-USD 24 lakh'), 'USD 1800000 - USD 2400000 per year');
  const parsed = parseCompText('USD 18-USD 24 lakh');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [1800000, 2400000, 'USD', 'year']);
  const inr = parseCompText('INR 18 - INR 24 lakh');
  assert.deepEqual([inr.min, inr.max, inr.currency], [1800000, 2400000, 'INR']);
});

// CodeRabbit on #8957: the bonus filter runs before the notation is expanded, so
// a lakh bonus has to be read as a bonus figure there. It was left in place,
// expanded, and lowered the salary floor to the bonus's own rupees.
test('a bonus written in lakh is not read as salary', () => {
  const parsed = parseCompText('Salary ₹1,800,000-₹2,400,000 plus ₹2-₹3 lakh joining bonus');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [1800000, 2400000, 'INR', 'year']);
  const lpa = parseCompText('Salary: ₹18-24 LPA plus ₹2-3 lakh joining bonus');
  assert.deepEqual([lpa.min, lpa.max, lpa.currency], [1800000, 2400000, 'INR']);
});

// CodeRabbit on #8957: the period a figure is written in belongs to the band, so
// a band that states "per year" is not reported as the payroll word's monthly.
test('the stated period comes from the band, not the payroll word', () => {
  const parsed = parseCompText('Monthly payroll: £60,000-£70,000 per year');
  assert.deepEqual([parsed.min, parsed.max, parsed.statedPeriod], [60000, 70000, 'year']);
  const monthly = parseCompText('Monthly payroll: £5,000-£6,000');
  assert.deepEqual([monthly.min, monthly.max, monthly.statedPeriod], [60000, 72000, 'month']);
});

// CodeRabbit on #8957: an hourly band and a monthly one are not comparable, and
// annualising the second beside the first reported 30-72000 an hour. The bands on
// the first band's basis are the ones reported.
test('an hourly band and a monthly band are not mixed', () => {
  const parsed = parseCompText('$30-$35 per hour, or $5,000-$6,000 per month');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [30, 35, 'USD', 'hour']);
  const monthlyFirst = parseCompText('$5,000-$6,000 per month, or $30-$35 per hour');
  assert.deepEqual([monthlyFirst.min, monthlyFirst.max, monthlyFirst.period], [60000, 72000, 'year']);
});

// adityajai119 on #8957: "and" joins a range in RANGE_JOIN and in the provider's
// own amount reader, but not in the expansion, so only the top bound carried a
// unit and the range collapsed to it ("Between 18 and 24 LPA" read 2400000 alone).
test('a range joined by "and" expands both bounds', () => {
  for (const text of ['Between 18 and 24 LPA', '18 and 24 LPA']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [1800000, 2400000, 'INR', 'year'], text);
  }
  const marked = parseCompText('Between ₹18 and ₹24 LPA');
  assert.deepEqual([marked.min, marked.max, marked.currency], [1800000, 2400000, 'INR']);
});

// adityajai119 on #8957: the mixed lakh/crore guard aborted the whole text, so a
// crore mentioned anywhere dropped a valid LPA range, and a bare "Cr" (Cr(VI), or
// CR for Costa Rica) counted as a crore. The guard belongs to the range that
// mixes, and a crore needs a figure in front of it.
test('a crore mentioned elsewhere does not stop a lakh range', () => {
  for (const text of [
    '₹18-24 LPA. We are a 500 crore company.',
    '₹18-24 LPA. Cr(VI) safety training provided.',
  ]) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [1800000, 2400000, 'INR', 'year'], text);
  }
  // The range that does mix its units is still left alone rather than guessed.
  assert.equal(parseCompText('₹0.5Cr - ₹90LPA'), null);
});

test('a bare CR is not a crore', () => {
  const parsed = parseCompText('Analyst, San José, CR: $30-$35');
  assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.period], [30, 35, 'USD', 'hour']);
  assert.equal(parseCompText('Cr(VI) safety training, ₹18-24 LPA').currency, 'INR');
});

// adityajai119 on #8957: "upto" is written as often as "up to", and with LPA now
// read the spelling shows up in postings.
test('"upto" marks a ceiling', () => {
  const parsed = parseCompText('Upto 24 LPA');
  assert.equal(parsed.upTo, true);
  assert.equal(parsed.max, 2400000);
});

// santifer on #8957: the period next to the amount wins over a later payroll
// word (CodeRabbit's Major at lib/comp-fields.mjs:1045). "a year" is anchored to
// the figure in front of it, and the clause starts where that figure ends, so the
// year was not seen at all and the "monthly" of the bonus re-scaled the figure.
test('the period beside the amount beats a later payroll word', () => {
  for (const text of [
    '$60,000 a year plus monthly bonus',
    '$60,000 a year plus a monthly bonus',
    '$60,000 a year plus monthly pay',
  ]) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.statedPeriod], [60000, 60000, 'USD', 'year'], text);
  }
  // With no period on the figure itself, the monthly word is the period.
  assert.equal(parseCompText('$60,000 plus monthly bonus').min, 720000);
});

// santifer on #8957: the same rule in the other spellings. "pa" and "p.a." are
// the year shorthand the money reader folds into the figure, so the clause
// periodAfter sees starts after it and only the bonus's "monthly" was left.
test('pa and p.a. beside the amount beat a later monthly bonus', () => {
  for (const text of [
    'GBP 60,000 pa plus monthly bonus',
    'GBP 60,000 p.a. plus monthly bonus',
    'GBP 60,000 per year plus monthly bonus',
    'GBP 60,000 per annum plus monthly bonus',
  ]) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.statedPeriod], [60000, 60000, 'GBP', 'year'], text);
  }
});

// The lakh path decides its own period from the clause, and it looked for a
// month anywhere in it, so the bonus beat the "per year" written next to the
// figure: 7,200,000 a year instead of 600,000.
test('a lakh with a year beside it is annual even when a monthly bonus follows', () => {
  for (const text of [
    'INR 6 lakh per year plus monthly bonus',
    'INR 6 lakh per annum plus monthly bonus',
    'INR 6 lakh p.a. plus monthly bonus',
    'INR 6 lakh pa plus monthly bonus',
    'INR 6 lakh a year plus monthly bonus',
  ]) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.statedPeriod], [600000, 600000, 'INR', 'year'], text);
  }
  // The month beside the figure still wins over nothing, and a lakh with no
  // period of its own stays annual.
  assert.equal(parseCompText('INR 6 lakh per month plus annual bonus').min, 7200000);
  assert.equal(parseCompText('INR 6 lakh plus monthly bonus').min, 7200000);
});

// santifer on #8957: only LPA is annual by itself. A lakh or crore figure that
// states a month is monthly pay, and the rewrite no longer stamps "per year" over
// it.
test('a lakh figure that states a month is monthly pay', () => {
  const monthly = parseCompText('₹6 lakh per month');
  assert.deepEqual(
    [monthly.min, monthly.max, monthly.currency, monthly.period, monthly.statedPeriod],
    [7200000, 7200000, 'INR', 'year', 'month'],
  );
  // With no period of its own the lakh is annual, and LPA always is.
  const plain = parseCompText('₹6 lakh');
  assert.deepEqual([plain.min, plain.statedPeriod], [600000, 'year']);
  assert.equal(parseCompText('₹6 lakh per annum').min, 600000);
  // A payroll word is not the figure's period: the clause stops at the comma.
  assert.equal(parseCompText('₹18-24 lakh, paid monthly').min, 1800000);
});
