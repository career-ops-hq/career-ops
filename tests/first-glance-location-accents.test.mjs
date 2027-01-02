import test from 'node:test';
import assert from 'node:assert/strict';
import { assessLocation, bucketFor, loadLocationNeedles } from '../first-glance.mjs';

function locate(city, location) {
  return assessLocation(location, loadLocationNeedles({ location: { city } }));
}

test('accented place names match the profile city in any spelling', () => {
  const cases = [
    ['Zurich', 'Zurich, Switzerland'],
    ['Zurich', 'Zürich, Switzerland'],
    ['São Paulo', 'Sao Paulo, Brazil'],
    ['Malmö', 'Malmo, Sweden'],
  ];
  for (const [city, location] of cases) {
    const loc = locate(city, location);
    assert.equal(loc.status, 'fit', `${city} vs ${location}`);
    assert.equal(loc.label, location);
    assert.equal(bucketFor({ level: 'strong', fit: 'primary' }, loc), 'worth');
  }
});

test('a different city still mismatches', () => {
  const loc = locate('Zurich', 'Geneva, Switzerland');
  assert.equal(loc.status, 'mismatch');
  assert.equal(bucketFor({ level: 'strong', fit: 'primary' }, loc), 'maybe');
});

test('a voiced kana city does not match its unvoiced spelling', () => {
  // foldAccents leaves kana decomposed: ナゴヤ folds to ナコ plus U+3099, so
  // without NFC (and \p{M} in the boundaries) it matched the city ナコ.
  for (const [city, location] of [['ナコ', 'ナゴヤ'], ['ナカ', 'ナガ']]) {
    assert.equal(locate(city, location).status, 'mismatch', `${city} vs ${location}`);
  }
});

test('a combining mark outside U+0300..U+036F does not split a word', () => {
  // U+05B0 (Hebrew point) is not stripped by foldAccents, so without \p{M}
  // in the word boundaries the city "ba" matched inside "ba" + U+05B0.
  assert.equal(locate('ba', 'ba\u05b0').status, 'mismatch');
});

test('a city that folds to nothing or one letter matches no location', () => {
  // Only combining marks: folds to "" and used to match every location.
  for (const location of ['Geneva, Switzerland', 'London, UK']) {
    assert.equal(locate('\u0301\u0302', location).status, 'mismatch', location);
  }
  // Two code points before folding, a one-letter "e" after.
  assert.equal(locate('e\u0301', 'A & E, Germany').status, 'mismatch');
});
