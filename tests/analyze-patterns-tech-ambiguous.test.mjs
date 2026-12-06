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
