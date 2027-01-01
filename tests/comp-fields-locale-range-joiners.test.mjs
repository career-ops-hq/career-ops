import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCompText } from '../lib/comp-fields.mjs';

const localeRanges = [
  ['German bis', '45.000 bis 60.000 €', 45000, 60000],
  ['French à', 'de 45.000 à 60.000 €', 45000, 60000],
  ['French et', 'entre 45.000 et 60.000 €', 45000, 60000],
  ['Spanish y', 'entre 45.000 y 60.000 euros', 45000, 60000],
  ['Italian e', 'tra 45.000 e 60.000 €', 45000, 60000],
  ['Dutch tot', '45.000 tot 60.000 euro', 45000, 60000],
  ['French k shorthand', 'Entre 45 et 55 k€', 45000, 55000],
  ['German currency code', 'zwischen 45.000 und 60.000 EUR', 45000, 60000],
  ['French currency on both bounds', '€45.000 à €60.000', 45000, 60000],
  ['Dutch currency on both bounds', 'van €45.000 tot €60.000', 45000, 60000],
];

for (const [name, text, min, max] of localeRanges) {
  test(`${name} salary range is parsed as a range`, () => {
    const parsed = parseCompText(text);
    assert.ok(parsed, `could not parse ${JSON.stringify(text)}`);
    assert.deepEqual([parsed.min, parsed.max, parsed.currency, parsed.single], [min, max, 'EUR', false]);
  });
}

test('English range joiners keep working', () => {
  for (const text of ['between $90,000 and $120,000', '$90,000 to $120,000']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed?.min, parsed?.max, parsed?.currency, parsed?.single], [90000, 120000, 'USD', false]);
  }
});
