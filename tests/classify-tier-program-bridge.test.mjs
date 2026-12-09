import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTier } from '../classify-tier.mjs';

test('every level marker bridges a programme role', () => {
  assert.equal(classifyTier('Fresher Program Director'), 'senior');
  assert.equal(classifyTier('Intern Program Director'), 'senior');
});

test('a decomposed accent matches like the precomposed title', () => {
  assert.equal(classifyTier('Júnior Engineer'), 'entry');
  assert.equal(classifyTier('Júnior Engineer'), 'entry');
});

test('a senior word after a separator names the office, not the role', () => {
  assert.equal(classifyTier('Júnior Program Analyst, Office of the Director'), 'entry');
  assert.equal(classifyTier('Junior Staff Accountant'), 'entry');
});

test('a hyphenated senior role is not truncated', () => {
  assert.equal(classifyTier('Intern Program Vice-President'), 'senior');
});

test('a leading context clause is not the role', () => {
  assert.equal(classifyTier('Engineering, Intern Program Director'), 'senior');
});

test('accented and abbreviated senior markers bridge the guard', () => {
  assert.equal(classifyTier('Intern Program Sênior Engineer'), 'senior');
  assert.equal(classifyTier('Intern Program SVP'), 'senior');
  assert.equal(classifyTier('Intern Program EVP'), 'senior');
});

test('plain VP and é-accented senior bridge the guard', () => {
  assert.equal(classifyTier('Intern Program VP'), 'senior');
  assert.equal(classifyTier('Intern Program Sénior Engineer'), 'senior');
});

test('a distinguished role bridges the guard', () => {
  assert.equal(classifyTier('Intern Program Distinguished Engineer'), 'senior');
});

test('"distinguished" must modify the role, not an event series', () => {
  assert.equal(classifyTier('Intern Program Distinguished Engineer'), 'senior');
  assert.equal(classifyTier('Intern Program Distinguished Lecture Series Coordinator'), 'intern');
});

test('qualified distinguished roles stay senior; the series stays mid', () => {
  assert.equal(classifyTier('Intern Program Distinguished Software Engineer'), 'senior');
  assert.equal(classifyTier('Distinguished Lecture Series Coordinator'), 'mid');
  assert.equal(classifyTier('Distinguished Engineer'), 'senior');
});
