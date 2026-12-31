import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, extractSkills } from '../skill-extract.mjs';
import { keywordsFromJdText } from '../keyword-match.mjs';

const AMBIGUOUS = ['Rails', 'Swift', 'Rust', 'Scala', 'Spark', 'Spring', 'React'];

test('everyday prose is not read as a skill (#10689)', () => {
  for (const text of [
    'Subject matter expert in payment rails and infrastructure',
    'We value a swift response to customers',
    'Een breed scala aan taken in alle rust',
    'Swift and friendly communication is key',
    'Spark your career growth with us',
    'React to incidents quickly and calmly',
    'Spring into action with our team',
    'Spring 2026 cohort starts in March',
    '- Swift and friendly communication',
    'We value speed. Swift and friendly communication matters.',
  ]) {
    const found = [...extractSkills(text)].filter((skill) => AMBIGUOUS.includes(skill));
    assert.deepEqual(found, [], text);
  }
});

test('the capitalized name, clear phrases and sentence-start skills still count', () => {
  const cases = [
    ['Experience with Ruby on Rails', 'Rails'],
    ['ruby on rails developer', 'Rails'],
    ['Ruby on Rails', 'Ruby'],
    ['Experience with apache spark', 'Spark'],
    ['Swift language preferred', 'Swift'],
    ['We are looking for a Swift developer', 'Swift'],
    ['React is a plus', 'React'],
    ['Swift, Rust and Python', 'Rust'],
    ['Expert in Spring Boot and React', 'Spring'],
    ['Experience with Scala and Apache Spark', 'Scala'],
    ['- Rails developer', 'Rails'],
    ['React Native apps', 'React Native'],
  ];
  for (const [text, skill] of cases) assert.ok(extractSkills(text).has(skill), `${skill} in "${text}"`);
  assert.equal(extractSkills('React Native apps').has('React'), false);
});

test('canonicalize still resolves the lowercase spelling of the skill names', () => {
  for (const skill of AMBIGUOUS) assert.equal(canonicalize(skill.toLowerCase()), skill);
});

test('keyword-match does not take "payment rails" or "a swift response" as JD keywords', () => {
  const keywords = keywordsFromJdText('Requirements\n- Knowledge of payment rails\n- A swift response to customers\n- SQL');
  assert.deepEqual(keywords, ['SQL']);
});
