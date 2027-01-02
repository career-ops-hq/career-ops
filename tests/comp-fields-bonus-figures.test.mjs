// A figure a bonus word names ("$1,500 sign-on bonus", "Treuebonus von 5.000 EUR") is not the
// posting's pay. The lines come from postings in the Kaggle techmap set (September 2021).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';

const range = (text) => {
  const p = parseCompText(text);
  return p && [p.min, p.max, p.currency, p.period];
};

test('a bonus figure alone is no pay', () => {
  for (const text of [
    "WE'RE OFFERING $1,500 SIGN ON BONUS THIS MONTH!!!",
    '!! $2,500 POTENTIAL RETENTION BONUS !!',
    'TO APPLY $6,000 Signing Bonus! NO MORE FLAT RATE! GUARANTEED HOURLY RATE',
    'Up to $20,000 SIGN ON BONUS for RNs with minimum of 2 years ED experience.',
    'SIGN ON BONUS $1,000 The position of Certified Nursing Assistant',
    '$50 sign-on bonus for vaccinated employees Weekly pay with direct deposit',
    'receive a £1000 sign on bonus (PRO RATA)',
    '$5,000 - $10,000 relocation bonus',
    'einen zusätzlichen Treuebonus von 5.000 EUR anzubieten',
    'Einen Willkommensbonus von bis zu 2.500 € • übertarifliche Bezahlung',
    '1000€ Starterprämie nach 3 Monaten Betriebszugehörigkeit',
  ]) {
    assert.equal(parseCompText(text), null, text);
  }
});

test('the pay beside a bonus figure is read', () => {
  assert.deepEqual(range('receive a £1000 sign on bonus *** Pay: £11.10 per hour for day time shifts'), [11.1, 11.1, 'GBP', 'hour']);
  assert.deepEqual(range('$25/hr + $3,000 sign on bonus'), [25, 25, 'USD', 'hour']);
  assert.deepEqual(range('Pay Range $25 - $31 per hour, $5,000 retention bonus paid in quarterly installments'), [25, 31, 'USD', 'hour']);
  assert.deepEqual(range('$80,000 - $90,000 plus $5,000 signing bonus'), [80000, 90000, 'USD', 'year']);
  // "Up to" goes with the bonus, so the pay is not read as a maximum.
  const hourly = parseCompText('Up to $20,000 sign-on bonus. Pay: $30/hr');
  assert.deepEqual([hourly.min, hourly.max, hourly.upTo], [30, 30, false]);
});

test('a plain "bonus" leaves the figure as pay', () => {
  assert.deepEqual(range('Competitive salary of £28,000 bonus scheme'), [28000, 28000, 'GBP', 'year']);
  assert.deepEqual(range('Salary + bonus: £40,000 - £50,000'), [40000, 50000, 'GBP', 'year']);
  assert.deepEqual(range('$100k - $130k + Bonus & Benefits'), [100000, 130000, 'USD', 'year']);
  assert.deepEqual(range('£35k base salary + bonus, car / van, pension'), [35000, 35000, 'GBP', 'year']);
  assert.deepEqual(range('Sign-on bonus available. Salary $70,000 - $80,000'), [70000, 80000, 'USD', 'year']);
  assert.deepEqual(range('€60.000 - €70.000 per year, joining bonus'), [60000, 70000, 'EUR', 'year']);
});

test('a bonus in brackets after the pay does not disown it', () => {
  assert.deepEqual(range('$30-$35 per hour (plus bonus)'), [30, 35, 'USD', 'hour']);
  assert.deepEqual(range('$30-$35 (plus bonus)'), [30, 35, 'USD', null]);
  // Without a joiner the bracket names the figure.
  assert.equal(parseCompText('$30-$35 per hour (bonus)'), null);
});

test('a bonus word on the next line or in the next sentence leaves the pay alone', () => {
  assert.deepEqual(range('Salary: £50,000\nSigning bonus available'), [50000, 50000, 'GBP', 'year']);
  assert.deepEqual(range('Salary: £50,000. Signing bonus available'), [50000, 50000, 'GBP', 'year']);
  assert.deepEqual(range('Salary: $80,000 - $90,000\nSigning bonus: $5,000'), [80000, 90000, 'USD', 'year']);
});

test('a bonus named after a full stop does not remove the pay before it', () => {
  assert.deepEqual(range('$20-$25 per hour. Bonus available'), [20, 25, 'USD', 'hour']);
  assert.deepEqual(range('$20-$25 per hour. Sign-on bonus available.'), [20, 25, 'USD', 'hour']);
  // "Annual" is a period word and is blanked before the bonus check reads the text.
  assert.deepEqual(range('$20-$25 per hour. Annual bonus available'), [20, 25, 'USD', 'hour']);
  // The same sentence still names the figure.
  assert.equal(parseCompText('$20-$25 per hour bonus available'), null);
});

test('the full stop of an abbreviation does not end the sentence that names a figure', () => {
  for (const abbr of ['e.g.', 'i.e.', 'incl.', 'excl.', 'approx.', 'vs.', 'e.g.,', 'i.e.,']) {
    const read = parseCompText(`Base $30-$35; $120,000 (${abbr} RSUs)`);
    assert.deepEqual([read.min, read.max, read.periodUnstated], [30, 35, true], abbr);
  }
});

test('the period and currency said of a bonus go with it', () => {
  assert.deepEqual(range('$80,000 salary, $5,000 signing bonus paid monthly'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('$5,000 retention bonus paid monthly. Salary $80,000 per year'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Salary $80,000 per year + signing bonus $5,000 NZD'), [80000, 80000, 'USD', 'year']);
  // A period after a comma belongs to what follows it.
  assert.deepEqual(range('$5,000 signing bonus, monthly salary $4,000'), [48000, 48000, 'USD', 'year']);
});

test('a bonus in złoty is a bonus too', () => {
  assert.equal(parseCompText('5.000 zł sign-on bonus'), null);
  assert.deepEqual(range('Wynagrodzenie 8000 - 10000 zł miesięcznie, 5.000 zł sign-on bonus'), [96000, 120000, 'PLN', 'year']);
});

test('a bonus range can share a currency marker', () => {
  assert.equal(parseCompText('signing bonus $5k-10k'), null);
  assert.equal(parseCompText('5k to 10k USD signing bonus'), null);
  assert.deepEqual(range('Salary $80k plus signing bonus $5k-10k'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Salary $80k plus signing bonus 5k-10k USD'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Salary $80k plus $5k-10k signing bonus'), [80000, 80000, 'USD', 'year']);
});

test('a labeled salary beside a bonus is separate even with a dash', () => {
  assert.deepEqual(range('Signing bonus: $5k — 80k base salary'), [80000, 80000, null, 'year']);
  assert.deepEqual(range('Base salary 80k — $5k signing bonus'), [80000, 80000, null, 'year']);
  assert.deepEqual(range('Signing bonus: $5k - USD 80k base pay'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Signing bonus: $5k - 80k USD base pay'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Base pay: USD 80k - $5k signing bonus'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Salary $80k - $90k, $5k - $10k signing bonus'), [80000, 90000, 'USD', 'year']);
});

test('a plus that introduces a bonus does not turn the salary into a floor', () => {
  for (const text of ['$80,000 + signing bonus $5,000', '$80,000 + $5,000 signing bonus', '$80,000+$5,000 signing bonus', '$80,000 plus signing bonus $5,000']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.floorOnly], [80000, 80000, false], text);
  }
  for (const text of ['$80,000+', '$80,000+ signing bonus $5,000', '$80,000+ + signing bonus $5,000']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.floorOnly], [80000, null, true], text);
  }
});

test('a salary label with its own figure does not hold back the bonus range', () => {
  assert.deepEqual(range('Signing bonus: $5k-$10k base salary: $80k'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Signing bonus $5k-10k base salary of $80k'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Signing bonus: $5k-$10k base salary USD 80k'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('$80k base salary $5k-10k signing bonus'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('80k USD base salary $5k-10k signing bonus'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Signing bonus: $5k - 80k base salary'), [80000, 80000, null, 'year']);
  assert.deepEqual(range('Base salary 80k - $5k signing bonus'), [80000, 80000, null, 'year']);
});

test('a salary label without its own amount still keeps its figure out of the bonus range', () => {
  // A grade or level number in front is not the label's amount.
  assert.deepEqual(range('Grade 7 base salary $80k - $5k signing bonus'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Level 3 base pay $80k - $5k signing bonus'), [80000, 80000, 'USD', 'year']);
  // A colon, "of" or "is" after the label must lead to a figure.
  assert.deepEqual(range('Signing bonus: $5k - $80k base salary is paid annually'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Signing bonus: $5k - $80k base salary: competitive'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Signing bonus: $5k-$10k base salary is $80k'), [80000, 80000, 'USD', 'year']);
});

test('a salary label reads its figure through a floor word, a cap word or a coded colon', () => {
  assert.deepEqual(range('USD: 80000 base salary $5k-10k signing bonus'), [80000, 80000, 'USD', 'year']);
  for (const text of ['Signing bonus: $5k-$10k base salary: from $80k', 'Signing bonus: $5k-$10k base salary starting at $80k', 'Signing bonus: $5k-$10k base salary of at least $80k']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed.min, parsed.max, parsed.floorOnly], [80000, null, true], text);
  }
  // A code may stand before a sign, but a currency code alone is not a figure.
  assert.deepEqual(range('Signing bonus: $5k-$10k base salary: USD $80k'), [80000, 80000, 'USD', 'year']);
  assert.deepEqual(range('Signing bonus: $5k - $80k base salary: USD, paid annually'), [80000, 80000, 'USD', 'year']);
});

test('the top of a labeled salary range stays when a bonus word follows it', () => {
  assert.deepEqual(range('Salary: $80,000 - $90,000 signing bonus available'), [80000, 90000, 'USD', 'year']);
  assert.deepEqual(range('Pay range $80,000 to $90,000 relocation bonus'), [80000, 90000, 'USD', 'year']);
  assert.deepEqual(range('Salary: $80-90k USD signing bonus'), [80000, 90000, 'USD', 'year']);
  assert.deepEqual(range('Salary: 45.000 € - 60.000 € joining bonus'), [45000, 60000, 'EUR', 'year']);
  // Far above the figure in front, or below it, the last figure is the bonus.
  assert.deepEqual(range('Hourly pay: $25 - $1,000 signing bonus'), [25, 25, 'USD', 'hour']);
  assert.deepEqual(range('Salary $80,000 - $5,000 signing bonus'), [80000, 80000, 'USD', 'year']);
});

test('a bonus after a dash does not take the top of the salary range', () => {
  assert.deepEqual(range('$80,000 - $90,000 - $5,000 signing bonus'), [80000, 90000, 'USD', 'year']);
  assert.deepEqual(range('Salary: $80k - $90k - $5k signing bonus'), [80000, 90000, 'USD', 'year']);
  assert.deepEqual(range('45.000 € - 60.000 € - 2.500 € joining bonus'), [45000, 60000, 'EUR', 'year']);
  // A bonus range goes up, so it still goes as a whole.
  assert.deepEqual(range('$80k - $90k - $5k-$10k signing bonus'), [80000, 90000, 'USD', 'year']);
  assert.deepEqual(range('$80,000 - $5,000 - $10,000 signing bonus'), [80000, 80000, 'USD', 'year']);
  for (const text of ['signing bonus $5k-10k', '$5-10k signing bonus', '$5k-10 signing bonus', '$5,000 - $10,000 relocation bonus']) {
    assert.equal(parseCompText(text), null, text);
  }
});

test('"of base" inside a bonus clause does not make the bonus the pay', () => {
  assert.deepEqual(range('Base $30-$35; annual bonus $1K-$2K (10% of base)'), [30, 35, 'USD', null]);
  assert.deepEqual(range('base $50K-60K (bonus eligible)'), [50000, 60000, 'USD', 'year']);
});

test('a bonus range listed before the base range is not a bound of the pay', () => {
  assert.deepEqual(range('Bonus $100-$200; Base $30-$35'), [30, 35, 'USD', null]);
  assert.deepEqual(range('Bonus $100-$200; Base $30-$35 per hour'), [30, 35, 'USD', 'hour']);
  assert.equal(parseCompText('Bonus $100-$200'), null);
});
