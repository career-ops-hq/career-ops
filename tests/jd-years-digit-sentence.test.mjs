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

test('a word number is not matched inside a longer word', () => {
  const r = parseYearsRequirement('Years of experience: eighteen years');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 18);
});

test('a team size in a preferred clause does not make the figure required', () => {
  const r = parseYearsRequirement('Requirements:\n- 5 years of experience, preferably for a 3-person team');
  assert.equal(r.status, 'preferred-only');
  assert.equal(r.display, 'pref 5+');
});

test('a unitless figure still keeps its own preferred cue to itself', () => {
  const r = parseYearsRequirement('5 years of experience required, 8+ preferred');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 5);
});

test('every years label in a sentence gains its unit, not just the first', () => {
  const r = parseYearsRequirement('Years of experience: 5 preferred, experience (years): 3 required.');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 3);
});

test('a hyphenated year figure keeps a trailing preferred cue to itself', () => {
  const r = parseYearsRequirement('5 years of experience, 3-year experience preferred');
  assert.equal(r.status, 'stated');
  assert.equal(r.min, 5);
  assert.equal(r.mentions[0].kind, 'required');
  assert.equal(r.mentions[1].kind, 'preferred');
  assert.equal(r.mentions[1].floor, 3);
});
