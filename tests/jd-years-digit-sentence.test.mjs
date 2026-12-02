import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement } from '../jd-years.mjs';

test('a sentence that opens with a digit is split from the one before it', () => {
  const r = parseYearsRequirement('We were founded 15 years ago. 3 years of experience required');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 3);
});

test('a company age sentence before a digit-led requirement is not the bar', () => {
  const r = parseYearsRequirement('Our team has been together for 20 years. 5+ years of experience required.');
  assert.equal(r.min, 5);
});

test('abbreviations followed by a digit stay whole', () => {
  const r = parseYearsRequirement('Requires a B.S. 3 years of experience required');
  assert.equal(r.min, 3);
});
