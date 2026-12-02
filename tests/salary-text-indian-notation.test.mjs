// tests/salary-text-indian-notation.test.mjs — parseAmount reads Indian salary
// spellings, and the "a year" / "p.a." annual suffixes.
//
// Indian postings group digits 3-2-2 ("12,00,000" for 1.2 million), mark the
// rupee with ₹ or "Rs.", and end the range with "per annum" or "p.a.". US
// postings end a range with "a year" ("$100,000 - $120,000 a year"). Before
// this change parseAmount read "6,00,000" as 6 (the first comma is not
// followed by three digits, so it was kept as a decimal point) and returned
// null for the suffix and ₹ shapes, so an Indian report's advertised pay went
// into prescore and salary-gap either wrong by 100,000x or as "—".
import { pass, fail } from './helpers.mjs';
import { parseAmount, compensationPeriod, compensationCurrency } from '../providers/_salary-text.mjs';

console.log('\n_salary-text — Indian notation, "a year" and "p.a." suffixes');

function expect(raw, expected) {
  const got = parseAmount(raw);
  const same = expected === null
    ? got === null
    : got !== null && got.min === expected.min && got.max === expected.max;
  same
    ? pass(`${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`)
    : fail(`${JSON.stringify(raw)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
}

// Indian digit grouping (3-2-2) reads as the full figure, not the first group.
expect('6,00,000 - 9,00,000 INR per annum', { min: 600000, max: 900000 });
expect('12,00,000', { min: 1200000, max: 1200000 });
expect('1,23,45,678', { min: 12345678, max: 12345678 });
expect('6,50,000', { min: 650000, max: 650000 });

// The rupee symbol and "Rs." marker are stripped like any other currency mark.
expect('₹6,50,000 – ₹9,75,000', { min: 650000, max: 975000 });
expect('₹12,00,000 per annum', { min: 1200000, max: 1200000 });
expect('Rs. 12,00,000 p.a.', { min: 1200000, max: 1200000 });
expect('Rs 8,00,000', { min: 800000, max: 800000 });

// "a year" and "p.a." close an annual figure like "per year" already does.
expect('$100,000 - $120,000 a year', { min: 100000, max: 120000 });
expect('$100k - $120k a year', { min: 100000, max: 120000 });
expect('$80,000-$95,000 p.a.', { min: 80000, max: 95000 });
expect('90,000 USD a year', { min: 90000, max: 90000 });

// The suffixes read as the annual period, so a non-annual string still fails closed.
{
  const ok = compensationPeriod('$100,000 - $120,000 a year') === 'annual'
    && compensationPeriod('12,00,000 p.a.') === 'annual';
  ok ? pass('"a year" and "p.a." read as annual') : fail('"a year" and "p.a." read as annual');
}

// Review-timing prose is not a pay period: an explicit non-annual period beats
// a trailing "a year" / "p.a.", and the string fails closed exactly as before
// the suffixes were added (CodeRabbit on #8277).
expect('$5,000 USD • per month; review after a year', null);
expect('5,000 USD per month, reviewed a year', null);
expect('60,000 per month p.a.', null);
{
  const ok = compensationPeriod('$5,000 USD • per month; review after a year') === 'monthly'
    && compensationPeriod('5,000 USD per month, reviewed a year') === 'monthly'
    && compensationPeriod('$25/hr, reviewed a year') === 'hourly';
  ok ? pass('explicit non-annual period beats "a year" prose') : fail('explicit non-annual period beats "a year" prose');
}

// ₹ names exactly one currency; "Rs" does not (INR, PKR, LKR, NPR, SCR, MUR),
// so it stays a no-guess exactly like a bare "$".
{
  const ok = compensationCurrency('₹12,00,000 – ₹18,00,000') === 'INR'
    && compensationCurrency('Rs. 12,00,000') === undefined;
  ok ? pass('₹ is INR, "Rs" stays unread') : fail('₹ is INR, "Rs" stays unread');
}

// Existing spellings keep their meaning.
expect('100,000', { min: 100000, max: 100000 });
expect('1,000,000', { min: 1000000, max: 1000000 });
expect('85,000 - 95,000', { min: 85000, max: 95000 });
expect('12,345', { min: 12345, max: 12345 });
expect('45.000,00 EUR', { min: 45000, max: 45000 });
expect('$123,684—$254,644 USD', { min: 123684, max: 254644 });
expect('kr 1.100.000 – 1.400.000', { min: 1100000, max: 1400000 });

// Spelled-out lakh/crore ("12-18 LPA", "1.2 Cr") is a follow-up, not this
// change: today it is no figure at all, which fails safe.
expect('12-18 LPA', null);
expect('1.2 Cr per annum', null);
