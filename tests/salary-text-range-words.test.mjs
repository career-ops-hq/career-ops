// tests/salary-text-range-words.test.mjs — parseAmount reads a range written
// with words instead of a dash.
//
// Postings write "$100,000 to $120,000" or "between 90k and 110k". parseAmount
// only accepted a dash between the bounds, so both came back null and
// salary-gap.mjs and prescore.mjs dropped the advertised pay.
import { pass, fail } from './helpers.mjs';
import { parseAmount, parseAnnualCompensation } from '../providers/_salary-text.mjs';

console.log('\n_salary-text — ranges written with words');

function expect(read, raw, expected) {
  const got = read(raw);
  const same = expected === null
    ? got === null
    : got !== null && got.min === expected.min && got.max === expected.max;
  same
    ? pass(`${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`)
    : fail(`${JSON.stringify(raw)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
}

expect(parseAmount, '$100,000 to $120,000', { min: 100000, max: 120000 });
expect(parseAmount, '100k to 120k', { min: 100000, max: 120000 });
expect(parseAmount, '€60.000 to €80.000', { min: 60000, max: 80000 });
expect(parseAmount, 'from $80k to $100k', { min: 80000, max: 100000 });
expect(parseAmount, 'between $90,000 and $110,000', { min: 90000, max: 110000 });
expect(parseAmount, 'Between 90k and 110k per year', { min: 90000, max: 110000 });
expect(parseAmount, '$100,000 through $120,000', { min: 100000, max: 120000 });
expect(parseAnnualCompensation, '$100k to $120k USD', { min: 100000, max: 120000 });
expect(parseAnnualCompensation, '$50 to $60 per hour', null);
expect(parseAmount, 'up to $200k', null);
expect(parseAmount, '$100,000 to', null);
