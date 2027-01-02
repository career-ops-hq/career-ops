import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTitle, normalizeRoleTitle } from '../prescore.mjs';

const score = (title, primary) => scoreTitle(title, { primary, archetypes: [] }).score;

for (const [posting, target] of [
  ['Sr. Software Engineer', 'Senior Software Engineer'],
  ['Snr Backend Engineer', 'Senior Backend Engineer'],
  ['Jr Data Engineer', 'Junior Data Engineer'],
  ['Engineering Mgr', 'Engineering Manager'],
  ['Sr Software Eng', 'Senior Software Engineer'],
  ['Software Engineer - Part Time', 'Software Engineer'],
]) {
  test('abbreviated level or role word still matches the target: ' + posting, () => {
    assert.equal(score(posting, [target]), 5);
  });
}

for (const [posting, target] of [
  ['Sr Accountant', 'Sr Data Engineer'],
  ['Jr Nurse', 'Jr Data Analyst'],
  ['Accountant III', 'Data Engineer III'],
  ['Mechanical Engineer II', 'Software Engineer II'],
  ['Sales Manager (Mgr)', 'Engineering Mgr'],
  ['Nurse - Full Time', 'Software Engineer - Full Time'],
]) {
  test('a shared level or mode token alone is not title overlap: ' + posting, () => {
    assert.equal(score(posting, [target]), 1);
  });
}

test('IV stays a content token (IV Nurse)', () => {
  assert.ok(normalizeRoleTitle('IV Nurse').tokens.includes('iv'));
});
