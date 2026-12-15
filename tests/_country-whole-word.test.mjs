// tests/_country-whole-word.test.mjs — one case-insensitive whole-word matcher
// for providers, instead of five copies that can drift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasWholeWord } from '../providers/_country.mjs';

test('matches a whole word case-insensitively', () => {
  assert.equal(hasWholeWord('Remote in Berlin', 'berlin'), true);
  assert.equal(hasWholeWord('BERLIN, DE', 'Berlin'), true);
});

test('does not match a word as a prefix or suffix of another', () => {
  assert.equal(hasWholeWord('Berlina', 'Berlin'), false);
  assert.equal(hasWholeWord('Niger', 'Nige'), false);
});

test('does not match a needle embedded mid-word on either side', () => {
  assert.equal(hasWholeWord('XBerlin', 'Berlin'), false);
  assert.equal(hasWholeWord('Berlin1', 'Berlin'), false);
  assert.equal(hasWholeWord('éBerlin', 'Berlin'), false);
});

test('a multi-word needle stays a whole phrase', () => {
  assert.equal(hasWholeWord('Based in San Francisco, CA', 'San Francisco'), true);
  assert.equal(hasWholeWord('San Franciscan', 'San Francisco'), false);
});

test('regex metacharacters in the needle are literal', () => {
  assert.equal(hasWholeWord('C++ engineer', 'C++'), true);
  assert.equal(hasWholeWord('C engineer', 'C++'), false);
});