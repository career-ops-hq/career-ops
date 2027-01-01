// "Non-permanent contract" says the contract is not a permanent one, so it
// stays a contract. The negation must hold however the words are joined:
// labels arrive with doubled spaces, doubled hyphens or a spaced hyphen
// ("Non - permanent contract") as often as with a single hyphen. The labels
// are written for this test; they are not copied from live postings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmploymentType } from '../../providers/_employment-type.mjs';

test('a negated permanent contract stays a contract whatever joins the words', () => {
  for (const label of [
    'Non-permanent contract',
    'Non permanent contract',
    'Non  permanent contract',
    'Non--permanent contract',
    'Non - permanent contract',
    'Non__permanent contract',
    'Not  permanent contract',
    'Non-indefinite contract',
  ]) {
    assert.equal(normalizeEmploymentType(label), 'contract', label);
  }
});

test('a permanent contract with doubled separators still has no type', () => {
  for (const label of ['Permanent  contract', 'Permanent--contract', 'Permanent - contract', 'Open - ended contract']) {
    assert.equal(normalizeEmploymentType(label), undefined, label);
  }
});

test('a word that only ends in "non" does not negate the phrase', () => {
  assert.equal(normalizeEmploymentType('Canon permanent contract'), undefined);
});
