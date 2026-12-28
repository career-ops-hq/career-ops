// tests/verify-cv-facts-gpa.test.mjs — a grade point average is a claim the fact
// gate checks.
//
// No pattern read one, so a CV that said "GPA 4.0" passed against a cv.md that
// says "GPA 3.9". For a student it is the number most likely to be checked by
// the employer, and a rewriter only has to round it once.
//
// Run:  node --test tests/verify-cv-facts-gpa.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { metricClaims, auditClaims } from '../verify-cv-facts.mjs';

const claims = (text) => [...metricClaims(text)].sort();
const invented = (cv, source, config) => auditClaims(cv, source, config).invented;

test('every way of writing a GPA is the same claim', () => {
  for (const text of [
    'GPA 3.9', 'GPA: 3.9', 'GPA 3.9/4.0', 'GPA: 3.90 / 4.00', 'GPA of 3.9', 'GPA (major): 3.9', 'GPA (4.0 scale): 3.9',
    'Cumulative GPA: 3.9', 'CGPA 3.9', '3.9 GPA', '3.9/4.0 GPA', 'a 3.9 cumulative GPA', 'Grade Point Average: 3.9',
    '<strong>GPA:</strong> 3.9', '| GPA | 3.9 |', 'GPA 3,9',
  ]) assert.deepEqual(claims(text), ['gpa 3.9'], text);
});

test('a GPA the source does not state is invented', () => {
  assert.deepEqual(invented('GPA 4.0', 'GPA 3.9'), ['gpa 4']);
  // The scale in the source does not back the figure in the CV.
  assert.deepEqual(invented('GPA 4.0/4.0', 'GPA 3.9/4.0'), ['gpa 4']);
  assert.deepEqual(invented('Graduated with a 3.95 GPA', 'GPA: 3.59/4.0'), ['gpa 3.95']);
  assert.deepEqual(invented('GPA 3.9', 'BSc Computer Science, 2027'), ['gpa 3.9']);
});

test('a GPA the source states passes in another spelling', () => {
  assert.deepEqual(invented('GPA: 3.90/4.00', 'Graduated with a 3.9 GPA'), []);
  assert.deepEqual(invented('Grade point average of 8.7', 'CGPA: 8.7/10'), []);
  // The source gives the score without the word.
  assert.deepEqual(invented('GPA 3.966/4.0', '- High school, Lakeside Academy (2027), 3.966/4.0'), []);
  assert.deepEqual(invented('GPA 3.9', 'BSc, 3.9 / 4.0'), []);
});

test('allow_metrics lets a GPA through in any spelling', () => {
  assert.deepEqual(invented('GPA 3.9/4.0', 'BSc Computer Science', { allow_metrics: ['3.9 GPA'] }), []);
});

test('numbers near the word that are not a GPA make no GPA claim', () => {
  for (const text of [
    'Top 10 GPA in the cohort', 'Kept my GPA for 3 years', 'Tutored 1.5 years, and GPA rose', 'GPA 2027', 'Built a GPA calculator', 'GPAs 3.9',
  ]) assert.ok(!claims(text).some((claim) => claim.startsWith('gpa ')), `${text}: ${claims(text)}`);
  // The employer's requirement is not the candidate's figure.
  assert.deepEqual(claims('Your GPA requirement is 3.5.'), []);
});
