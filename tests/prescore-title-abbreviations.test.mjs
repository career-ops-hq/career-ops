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

for (const [posting, target] of [
  ['Golang Developer', 'Go Developer'],
  ['NodeJS Developer', 'Node.js Developer'],
  ['ReactJS Developer', 'React Developer'],
  ['React.js Developer', 'React Developer'],
  ['VueJS Developer', 'Vue.js Developer'],
  ['Node JS Developer', 'Node.js Developer'],
  ['Node.js Developer', 'JS Developer'],
  ['React.js Developer', 'JS Developer'],
  ['Vue.js Developer', 'JS Developer'],
  ['Go-to-Market Engineer', 'GTM Engineer'],
]) {
  test('language/runtime spelling variant matches target: ' + posting, () => {
    assert.equal(score(posting, [target]), 5);
  });
}

test('unrelated language or framework still does not match target', () => {
  assert.equal(score('Java Developer', ['Go Developer']), 1);
  assert.equal(score('Django Developer', ['Go Developer']), 1);
  assert.equal(score('VueJS Developer', ['NodeJS Developer']), 1);
  assert.equal(score('Vue.js Developer', ['NodeJS Developer']), 1);
  assert.equal(score('Next.js Developer', ['NodeJS Developer']), 1);
  assert.equal(score('Next.js Developer', ['Node.js Developer']), 1);
  assert.equal(score('Go-to-Market Developer', ['Golang Developer']), 1);
  assert.equal(score('Go-to-Market Developer', ['Go Developer']), 1);
});
