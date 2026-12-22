import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTitle, normalizeRoleTitle } from '../prescore.mjs';

const score = (title, primary) => scoreTitle(title, { primary, archetypes: [] }).score;

// Both spellings of the discipline abbreviate the same role: a bare "SRE"
// posting matches a spelled-out target exactly like the spelled-out form does.
test('bare SRE matches a senior spelled-out target like its spelled-out form', () => {
  assert.equal(score('SRE', ['Senior SRE']), 5);
  assert.equal(score('Site Reliability Engineer', ['Senior SRE']), 5);
});

test('SRE Manager stays at the token tier', () => {
  assert.equal(score('SRE Manager', ['Site Reliability Engineer']), 3);
});

// A leadership title that merely ends in the discipline is not the engineer role.
test('Director of SRE is not the engineer role', () => {
  assert.equal(score('Director of SRE', ['Site Reliability Engineer']), 3);
});

test('adjectival SRE prefixes still match the spelled-out target', () => {
  assert.equal(score('Senior SRE', ['Site Reliability Engineer']), 5);
  assert.equal(score('Platform SRE', ['Site Reliability Engineer']), 5);
});

// A trailing "IV" is a level numeral, like II and III: two titles sharing only
// it share nothing.
test('a shared trailing IV alone is not title overlap', () => {
  assert.equal(score('Accountant IV', ['Data Analyst IV']), 1);
});

test('a trailing IV does not count toward reverse containment', () => {
  assert.equal(score('Engineer IV', ['Senior AI Engineer']), 1);
});

test('a leading IV stays a content token (IV Nurse)', () => {
  assert.ok(normalizeRoleTitle('IV Nurse').tokens.includes('iv'));
});
