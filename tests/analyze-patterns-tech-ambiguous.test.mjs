import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBlockerType, extractTechMentions } from '../analyze-patterns.mjs';

test('lowercase rails / java / ruby prose is not a stack mention', () => {
  for (const prose of [
    'Establish guard rails for the deploy process',
    'Candidate rails against process',
    'A cup of java every morning standup',
    'Ruby red flags in the interview loop',
  ]) {
    assert.deepEqual(extractTechMentions(prose), [], prose);
  }
});

test('exact-case Rails / Ruby / Java still name the stack', () => {
  assert.deepEqual(extractTechMentions('Rails experience required'), ['Rails']);
  assert.deepEqual(extractTechMentions('knows Ruby and Java'), ['Ruby', 'Java']);
});

test('lowercase rails / java / ruby count when the next words name the stack', () => {
  assert.deepEqual(extractTechMentions('rails framework experience'), ['Rails']);
  assert.deepEqual(extractTechMentions('java developer needed'), ['Java']);
  assert.deepEqual(extractTechMentions('java 17 migration'), ['Java']);
  assert.deepEqual(extractTechMentions('java experience required'), ['Java']);
  // The prose reading is still refused when the next word is not a stack word.
  assert.deepEqual(extractTechMentions('a cup of java every morning'), []);
  assert.deepEqual(extractTechMentions('ruby developer with gem experience'), ['Ruby']);
});

test('all-lowercase "ruby on rails" names both stacks once', () => {
  assert.deepEqual(extractTechMentions('5 years of ruby on rails'), ['Ruby', 'Rails']);
  assert.deepEqual(extractTechMentions('Ruby on Rails development'), ['Ruby', 'Rails']);
  assert.deepEqual(extractTechMentions('ruby on rails, plus ruby gems'), ['Ruby', 'Rails', 'Ruby']);
});

test('extractBlockerType does not misclassify prose rails/java as stack-mismatch', () => {
  assert.equal(
    extractBlockerType({ description: 'Must establish guard rails for the on-call rotation', severity: 'hard' }),
    'other',
  );
  assert.equal(
    extractBlockerType({ description: 'Rails framework experience required', severity: 'hard' }),
    'stack-mismatch',
  );
});

test('lowercase java / ruby / rails in a skills phrase or a technology list still count', () => {
  assert.deepEqual(extractTechMentions('lack of java'), ['Java']);
  assert.deepEqual(extractTechMentions('experience with rails'), ['Rails']);
  assert.deepEqual(extractTechMentions('java, spring'), ['Java']);
  assert.deepEqual(extractTechMentions('python, java'), ['Python', 'Java']);
  assert.deepEqual(extractTechMentions('ruby/rails'), ['Ruby', 'Rails']);
  // Beverage prose and colour prose stay out.
  assert.deepEqual(extractTechMentions('coffee, java and tea'), []);
  assert.deepEqual(extractTechMentions('lunch of java and tea'), []);
  assert.deepEqual(extractTechMentions('Ruby red flags in the loop'), []);
});

test('a hyphen after "red" is the data structure, not the colour', () => {
  assert.deepEqual(extractTechMentions('Ruby red-black tree implementation required'), ['Ruby']);
  assert.deepEqual(extractTechMentions('Ruby red-black-tree implementation required'), ['Ruby']);
  assert.deepEqual(extractTechMentions('Ruby red-colored flags'), []);
  assert.deepEqual(extractTechMentions('Ruby red-hot market'), []);
});

test('all-caps JAVA / RUBY / RAILS name the stack', () => {
  assert.deepEqual(extractTechMentions('JAVA required'), ['Java']);
  assert.deepEqual(extractTechMentions('RUBY required'), ['Ruby']);
  assert.deepEqual(extractTechMentions('RAILS required'), ['Rails']);
});

test('the verb "react" is not React', () => {
  for (const prose of [
    'Needs to react quickly to production incidents',
    'Ability to react calmly and effectively in emergency situations',
    'Understand and react to client needs',
    'Ability to react and remain calm in difficult situations',
    'Ability to react appropriately to feedback',
    'Please react-to team feedback',
    'Ability to react/appropriately to feedback',
    'Hybrid role; must be strong and react quickly to incidents',
    'Strong react-to feedback ability',
    'Must be strong and react and remain calm under stress',
  ]) {
    assert.deepEqual(extractTechMentions(prose), [], prose);
  }
  // The gap falls through to the blocker it is about.
  assert.equal(
    extractBlockerType({ description: 'Hybrid role; must be strong and react quickly to incidents', severity: 'hard' }),
    'onsite-requirement',
  );
  assert.deepEqual(extractTechMentions('Use Python and react promptly to incidents'), ['Python']);
  assert.deepEqual(extractTechMentions('Use Python and react as needed'), ['Python']);
});

test('React, REACT and a lowercase react in a stack context still count', () => {
  const cases = [
    ['No React experience', ['React']],
    ['REACT required', ['React']],
    ['react js and node.js', ['React', 'Node.js']],
    ['react developer needed', ['React']],
    ['react-developer needed', ['React']],
    ['react development', ['React']],
    ['react engineers wanted', ['React']],
    ['react engineering', ['React']],
    ['react components', ['React']],
    ['react hooks', ['React']],
    ['react/hooks experience', ['React']],
    ['react apps', ['React']],
    ['react applications', ['React']],
    ['react code', ['React']],
    ['react frontend', ['React']],
    ['react front-end', ['React']],
    ['react experience', ['React']],
    ['react 18 upgrade', ['React']],
    ['experience with react', ['React']],
    ['experience with react to build dashboards', ['React']],
    ['WPF, react, angular or similar', ['React', 'Angular']],
    ['react native apps', ['React Native']],
  ];
  for (const [text, want] of cases) {
    assert.deepEqual(extractTechMentions(text), want, text);
  }
});

test('hyphenated React Native keeps its existing React classification', () => {
  for (const description of ['Requires react-native experience', 'Requires React-Native experience']) {
    assert.deepEqual(extractTechMentions(description), ['React'], description);
    assert.equal(extractBlockerType({ description, severity: 'hard' }), 'stack-mismatch');
  }
});
