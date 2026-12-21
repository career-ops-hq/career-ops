import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleFuzzyMatch } from '../role-matcher.mjs';

// The exact-title check is the only match for a title made of generic words
// ("Software Engineer"): the token tiers need a non-baseline word. Spacing must
// not decide it, or merge-tracker adds a second row for the same posting.
test('extra spaces between words are the same title', () => {
  assert.equal(roleFuzzyMatch('Product Manager', 'Product  Manager'), true);
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software   Engineer'), true);
  assert.equal(roleFuzzyMatch('Senior Software Engineer', 'Senior  Software Engineer'), true);
});

test('a tab, a line break or a non-breaking space is the same title', () => {
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software\tEngineer'), true);
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software\nEngineer'), true);
  assert.equal(roleFuzzyMatch('Software Engineer', 'Software\u00a0Engineer'), true);
  assert.equal(roleFuzzyMatch('Product Manager', 'Product\u202fManager'), true);
});

test('spacing next to a pipe still matches the stored slash', () => {
  assert.equal(roleFuzzyMatch('VP | Platform  Engineering', 'VP / Platform Engineering'), true);
});

test('spacing does not merge two different titles', () => {
  assert.equal(roleFuzzyMatch('Software  Engineer', 'Data Engineer'), false);
  assert.equal(roleFuzzyMatch('Product  Manager', 'Senior Product Manager'), false);
});
