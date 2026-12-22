// tests/salary-text-currencies-units.test.mjs — parseAmount and
// compensationCurrency read the spellings postings use outside the US/EU/UK:
// Swiss apostrophe grouping, M / Mio / million, the lakh and crore, dollar-family
// prefixes (R$, S$, A$, C$, NT$ ...), local symbols (₩ ₺ ฿ ₪ ₫ ₱ ₽ ₴ ₦) and the
// words zł, Kč, Ft and lei. Before, each of these returned null, so the posting's
// advertised pay never reached prescore or salary-gap.
import { pass, fail } from './helpers.mjs';
import { parseAmount, compensationCurrency } from '../providers/_salary-text.mjs';

console.log('\n_salary-text — currencies, units and Swiss grouping');

function expect(raw, min, max = min) {
  const got = parseAmount(raw);
  const same = min === null ? got === null : got !== null && got.min === min && got.max === max;
  same ? pass(`${JSON.stringify(raw)} -> ${min === null ? 'null' : `${min}-${max}`}`)
       : fail(`${JSON.stringify(raw)} -> ${JSON.stringify(got)}, expected ${min === null ? 'null' : `${min}-${max}`}`);
}
function currency(raw, expected) {
  const got = compensationCurrency(raw);
  got === expected ? pass(`currency ${JSON.stringify(raw)} -> ${expected}`) : fail(`currency ${JSON.stringify(raw)} -> ${got}, expected ${expected}`);
}

expect("CHF 120'000", 120000);
expect('CHF 120\u2019000 - 140\u2019000', 120000, 140000);
expect('R$ 8.000', 8000);
expect('S$8,000', 8000);
expect('A$120k', 120000);
expect('C$100k - C$120k', 100000, 120000);
expect('NT$ 1,200,000', 1200000);
expect('₩60,000,000', 60000000);
expect('₺45.000', 45000);
expect('฿50,000', 50000);
expect('50.000 zł', 50000);
expect('Kč 50 000', 50000);
expect('50 000 Kč', 50000);
expect('Ft 800 000', 800000);
expect('€1.5M', 1500000);
expect('1,5 M€', 1500000);
expect('1,2 Mio. €', 1200000);
expect('₹12L', 1200000);
expect('12 LPA', 1200000);
expect('8-12 LPA', 800000, 1200000);
expect('₹1.5 Cr', 15000000);
// unchanged behavior
expect('80-90k', 80000, 90000);
expect('$80K', 80000);
expect('100k tax', null);
expect('15 000 zł netto', null);
expect('5 months', null);
expect('$20-25/hr', null);
expect('80k (in thousands)', null);

currency('R$ 8.000', 'BRL');
currency('A$120k', 'AUD');
currency('NT$ 1,200,000', 'TWD');
currency('₩60,000,000', 'KRW');
currency('50.000 zł', 'PLN');
currency('50 000 Kč', 'CZK');
currency('$80K', undefined);
currency('R$ 8.000 or ₩ 5', '');
