// tests/salary-text-swiss-dash.test.mjs - parseAmount reads Swiss whole-franc amounts.
//
// Swiss postings end a whole amount with ".-" or ".–" ("CHF 120'000.-").
// Only the ",-" of Nordic and German amounts was removed, so these came back null.
import { pass, fail } from './helpers.mjs';
import { parseAmount } from '../providers/_salary-text.mjs';

console.log('\n_salary-text - Swiss whole-franc amounts');

function expect(raw, expected) {
  const got = parseAmount(raw);
  const same = expected === null
    ? got === null
    : got !== null && got.min === expected.min && got.max === expected.max;
  same
    ? pass(`${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`)
    : fail(`${JSON.stringify(raw)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
}

expect("CHF 120'000.-", { min: 120000, max: 120000 });
expect("CHF 120'000.–", { min: 120000, max: 120000 });
expect("CHF 100'000.- - 120'000.-", { min: 100000, max: 120000 });
expect("CHF 100'000.– – 120'000.–", { min: 100000, max: 120000 });
expect("100'000.- CHF pro Jahr", { min: 100000, max: 100000 });
expect("EUR 70.000,– - 85.000,–", { min: 70000, max: 85000 });
expect("650 000,-", { min: 650000, max: 650000 });
expect("$80.-", { min: 80, max: 80 });
expect("120'000.– 150'000", { min: 120000, max: 150000 });
expect("€80.000.– €90.000", { min: 80000, max: 90000 });
expect("€80.000.- €90.000", { min: 80000, max: 90000 });
expect("R$80.000.– R$90.000", { min: 80000, max: 90000 });
expect("A$ 80.000.– A$ 90.000", { min: 80000, max: 90000 });
expect("100000,- to 120000,-", { min: 100000, max: 120000 });
expect("CHF 100'000.- to 120'000.-", { min: 100000, max: 120000 });
