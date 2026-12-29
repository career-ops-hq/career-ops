// tests/salary-text-code-before-symbol.test.mjs - parseAmount reads a currency code followed by a symbol.
//
// "USD $100,000 - $120,000" came back null: the code was removed only right before
// a digit, so the "$" between them kept it in the text.
import { pass, fail } from './helpers.mjs';
import { parseAmount } from '../providers/_salary-text.mjs';

console.log('\n_salary-text - a currency code followed by a symbol');

function expect(raw, expected) {
  const got = parseAmount(raw);
  const same = expected === null
    ? got === null
    : got !== null && got.min === expected.min && got.max === expected.max;
  same
    ? pass(`${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`)
    : fail(`${JSON.stringify(raw)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
}

expect("USD $100,000 - $120,000", { min: 100000, max: 120000 });
expect("USD $100,000", { min: 100000, max: 100000 });
expect("CAD $90,000 to $110,000", { min: 90000, max: 110000 });
expect("USD $90k - USD $110k", { min: 90000, max: 110000 });
expect("EUR €60.000 - €80.000 per year", { min: 60000, max: 80000 });
expect("GBP £50,000", { min: 50000, max: 50000 });
expect("TAX $100,000", null);
expect("USD $50 per hour", null);
