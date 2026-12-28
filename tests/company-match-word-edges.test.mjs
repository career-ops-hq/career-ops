// tests/company-match-word-edges.test.mjs — companyMatch() lets a short name
// match a longer official one ("Nestlé" / "Nestlé Deutschland") only at a word
// edge, in any script. \b cannot do that: it is ASCII-only in JavaScript.
// Corporate forms (株式会社, 有限公司): tests/company-match-corporate-forms.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { companyMatch } from '../scan.mjs';
import { normalizeTextKey } from '../tracker-parse.mjs';

test('two empty or missing names are no signal, not a match', () => {
  assert.equal(companyMatch('', ''), false);
  assert.equal(companyMatch(null, undefined), false);
});

test('half-width kana and full-width spaces still match', () => {
  assert.equal(companyMatch('株式会社アカネ', '　株式会社ｱｶﾈ　'), true);
});

test('a longer name matches the shorter one at a word edge', () => {
  for (const [long, short] of [
    ['Nestlé Deutschland', 'Nestlé'],
    ['Telefónica Tech', 'Telefónica'],
    ['Zoë Ltd', 'Zoë'],
    ['Ørsted Energy', 'Ørsted'],
    ['कंपनी सॉफ्टवेयर', 'कंपनी'],
  ]) {
    assert.equal(companyMatch(long, short), true, `${long} / ${short}`);
    assert.equal(companyMatch(short, long), true, `${short} / ${long}`);
  }
});

test('a name inside a longer word is another company', () => {
  // The character right after the shorter name is a letter, a combining mark and
  // a digit in turn: each fails if its class leaves the boundary.
  for (const [a, b] of [
    ['Acme', 'Acmetric Ltd'],
    ['टाटा कंपनीी', 'टाटा कंपनी'],
    ['Acme2 Ltd', 'Acme'],
    ['Pacme Ltd', 'Acme'],
    ['Nestlé', 'Danone'],
  ]) assert.equal(companyMatch(a, b), false, `${a} / ${b}`);
});

test('normalizeTextKey joins words unless the caller passes a separator', () => {
  assert.equal(normalizeTextKey('株式会社アカネ'), '株式会社アカネ');
  assert.equal(normalizeTextKey('Acme, Inc.'), 'acmeinc');
  assert.equal(normalizeTextKey('Acme, Inc.', ' '), 'acme inc');
});

test('normalizeTextKey keys a missing value to an empty string', () => {
  assert.equal(normalizeTextKey(null), '');
  assert.equal(normalizeTextKey(undefined), '');
});
