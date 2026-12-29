// tests/salary-text-pa-suffix.test.mjs - parseAmount reads "pa" and "/annum" as a year.
//
// UK, Australian and Indian postings write "£30,000 pa". Only "p.a." and "per annum"
// were removed, so these came back null.
import { pass, fail } from './helpers.mjs';
import { compensationPeriod, parseAmount } from '../providers/_salary-text.mjs';

console.log('\n_salary-text - "pa" and "/annum" as a year');

function expect(raw, expected) {
  const got = parseAmount(raw);
  const same = expected === null
    ? got === null
    : got !== null && got.min === expected.min && got.max === expected.max;
  same
    ? pass(`${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`)
    : fail(`${JSON.stringify(raw)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
}

expect("£30,000 pa", { min: 30000, max: 30000 });
expect("£30k pa", { min: 30000, max: 30000 });
expect("£30,000 - £35,000 PA", { min: 30000, max: 35000 });
expect("AUD 90,000 pa", { min: 90000, max: 90000 });
expect("₹12-15 Lakhs PA", { min: 1200000, max: 1500000 });
expect("$100,000/annum", { min: 100000, max: 100000 });
expect("£30,000 p.a.", { min: 30000, max: 30000 });
expect("£30kpa", { min: 30000, max: 30000 });
expect("₹12 LPA", { min: 1200000, max: 1200000 });
expect("$100,000 PAYE", null);
expect("100,000 Papa", null);

const started = performance.now();
compensationPeriod(`9${' '.repeat(100_000)}PAYE`);
const took = performance.now() - started;
took < 1000 ? pass("a long run of spaces is read quickly") : fail(`a long run of spaces took ${Math.round(took)} ms`);

for (const [raw, want] of [
  ["9,000 CAD pa", "annual"],
  ["£30,000pa", "annual"],
  ["₹12-15 Lakhs PA", "annual"],
  ["$9,000/annum", "annual"],
  ["60k CAD pa", "annual"],
  ["9,000 € pa", "annual"],
  ["£30kpa", "annual"],
  ["£30,000 Pa", "annual"],
  ["£30,000.00 pa", "annual"],
  ["£90,000 gbp pa", "annual"],
  ["₹12-15 LAKHS PA", "annual"],
  ["5,000 CAD • Band 3 PA", null],
  ["100 Tampa", null],
  ["$5,000 for PA residents", null],
  ["Pittsburgh, PA", null],
  ["$50/hour, Pittsburgh, PA", "hourly"],
]) {
  const got = compensationPeriod(raw);
  got === want ? pass(`period of ${raw}: ${want}`) : fail(`period of ${raw}: ${got}, expected ${want}`);
}
