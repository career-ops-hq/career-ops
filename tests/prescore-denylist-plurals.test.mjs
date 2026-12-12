import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDomain } from '../prescore.mjs';

// Plural forms of denylist occupations are still non-software titles: a posting
// for "Waitresses" or "Notaries" is as far from software as its singular.
for (const title of ['Head Waitresses', 'Notaries Public', 'Waiters Needed', 'Head Nurses', 'Baristas Wanted', 'Cashiers Only']) {
  test(`a plural non-software title scores 1: ${title}`, () => {
    assert.equal(scoreDomain(title).score, 1);
  });
}

test('a plural tech title is still software', () => {
  assert.equal(scoreDomain('Software Engineers').score, 5);
});
