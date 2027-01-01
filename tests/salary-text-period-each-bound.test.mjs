// tests/salary-text-period-each-bound.test.mjs - parseAmount reads a range with the period on both bounds.
//
// Postings write "$80K/yr - $100K/yr" and "£45,000 per annum - £50,000 per
// annum". Only the last annual marker was removed, so both came back null.
import { pass, fail } from './helpers.mjs';
import { parseAmount } from '../providers/_salary-text.mjs';

console.log('\n_salary-text - a range with the period on both bounds');

function expect(raw, expected) {
  const got = parseAmount(raw);
  const same = expected === null
    ? got === null
    : got !== null && got.min === expected.min && got.max === expected.max;
  same
    ? pass(`${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`)
    : fail(`${JSON.stringify(raw)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
}

expect("$80K/yr - $100K/yr", { min: 80000, max: 100000 });
expect("$80,000.00/yr - $100,000.00/yr", { min: 80000, max: 100000 });
expect("£45,000 per annum - £50,000 per annum", { min: 45000, max: 50000 });
expect("$100,000 annually to $130,000 annually", { min: 100000, max: 130000 });
expect("45.000 €/Jahr - 55.000 €/Jahr", { min: 45000, max: 55000 });
expect("$90,000 a year - $95,000", { min: 90000, max: 95000 });
expect("£30,000 pa - £40,000 pa", { min: 30000, max: 40000 });
expect("$80,000/annum - $100,000/annum", { min: 80000, max: 100000 });
expect("$80,000/annum - $100 (per hour)", null);
expect("$40/hr - $50/hr", null);
expect("$40/hr - $100K/yr", null);
expect("$80,000/yr - $100 (per hour)", null);
expect("$80,000/yr - $100 • per hour", null);
expect("$80,000/yr - $100,000/yr • monthly bonus", { min: 80000, max: 100000 });
expect("$80,000/yr - $100,000 • monthly bonus", { min: 80000, max: 100000 });
expect("$80,000/yr - $100 (per hour) • annual bonus", null);
expect("$80,000/yr - $100 • hourly", null);
expect("£80,000/yr - £100 (pcm)", null);
expect("£80,000/yr - £100 • pcm", null);
expect("£80,000/yr - £100 (per calendar month)", null);
expect("£80,000/yr - £100 • per calendar month", null);
expect("$80,000/yr - $100 (gross, per hour)", null);
expect("$80,000/yr - $5,000 (paid monthly)", null);
expect("£80,000/yr - £100,000 (monthly bonus)", { min: 80000, max: 100000 });
expect("$80,000/yr - $100,000/yr (gross)", { min: 80000, max: 100000 });
expect("$80,000/yr - $100 (hourly rate)", null);
expect("$80,000/yr - $100 (annual rate) • hourly", null);
expect("$80,000/yr - $100,000 (annual rate)", { min: 80000, max: 100000 });
expect("$80,000/yr - $100/yr (hourly)", null);
expect("$80,000/yr - $100 • annual bonus • hourly", null);
expect("$80,000/yr - $100,000/yr • annual bonus • Remote", { min: 80000, max: 100000 });
expect("$80,000/yr - $100,000/yr (paid monthly)", { min: 80000, max: 100000 });
