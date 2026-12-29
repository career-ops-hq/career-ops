// tests/salary-text-local-range-words.test.mjs - parseAmount reads a range written with the words of another language.
//
// "60.000 € bis 80.000 €" and "de 45.000 € a 55.000 €" came back null, since
// only the English range words were read.
import { pass, fail } from './helpers.mjs';
import { parseAmount } from '../providers/_salary-text.mjs';

console.log('\n_salary-text - a range written with the words of another language');

function expect(raw, expected) {
  const got = parseAmount(raw);
  const same = expected === null
    ? got === null
    : got !== null && got.min === expected.min && got.max === expected.max;
  same
    ? pass(`${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`)
    : fail(`${JSON.stringify(raw)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
}

expect("60.000 € bis 80.000 €", { min: 60000, max: 80000 });
expect("von 60.000 bis 80.000 EUR", { min: 60000, max: 80000 });
expect("EUR 70.000 bis EUR 85.000 brutto/Jahr", { min: 70000, max: 85000 });
expect("45 000 € à 55 000 €", { min: 45000, max: 55000 });
expect("de 45k€ à 55k€ par an", { min: 45000, max: 55000 });
expect("de 45.000 € a 55.000 €", { min: 45000, max: 55000 });
expect("€ 50.000 tot € 60.000", { min: 50000, max: 60000 });
expect("500 000 till 600 000 SEK", { min: 500000, max: 600000 });
expect("od 120 000 do 150 000 zł", { min: 120000, max: 150000 });
expect("bis 80.000 €", null);
expect("4.000 € bis 5.000 € pro Monat", null);
expect("80.000 € bis Ende 2026", null);
