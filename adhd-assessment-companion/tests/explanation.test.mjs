import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExplanationMessages,
  parseExplanationReply
} from '../sidepanel/lib/tutor.js';

test('buildExplanationMessages asks for reasoning, a key idea and a tactic', () => {
  const messages = buildExplanationMessages({
    question: 'What is 15% of 240?',
    options: [{ label: 'A', text: '30' }, { label: 'B', text: '36' }],
    userAnswer: 'A',
    correctAnswer: 'B',
    skill: 'percentages'
  });
  assert.equal(messages.length, 2);
  assert.ok(messages[0].content.includes('NEXT TIME:'));
  assert.ok(messages[0].content.includes('KEY IDEA:'));
  assert.ok(messages[1].content.includes('Question: What is 15% of 240?'));
  assert.ok(messages[1].content.includes('A) 30'));
  assert.ok(messages[1].content.includes('Their answer: A (this was wrong)'));
  assert.ok(messages[1].content.includes('The correct answer is: B'));
  assert.ok(messages[1].content.includes('Sub-skill being tested: percentages'));
});

test('parseExplanationReply reads a well-formed explanation', () => {
  const raw = [
    'ANSWER: B) 36',
    'REASONING:',
    '- 10% of 240 is 24',
    '- Half of that is 12',
    '- 24 + 12 = 36',
    'KEY IDEA: Half of 15% is 7.5%, and 7.5% of 240 is 18.',
    'NEXT TIME: Break a percentage into halves before multiplying.'
  ].join('\n');
  const parsed = parseExplanationReply(raw);
  assert.equal(parsed.answer, 'B) 36');
  assert.equal(parsed.reasoning.length, 3);
  assert.equal(parsed.reasoning[0], '10% of 240 is 24');
  assert.ok(parsed.keyIdea.includes('Half of 15%'));
  assert.ok(parsed.nextTime.includes('Break a percentage'));
});

test('parseExplanationReply strips reasoning tags', () => {
  const parsed = parseExplanationReply('<think>hmm let me check</think>\nANSWER: B) 36');
  assert.equal(parsed.answer, 'B) 36');
  assert.ok(!parsed.answer.includes('think'));
});

test('parseExplanationReply handles an empty reply', () => {
  const parsed = parseExplanationReply('');
  assert.equal(parsed.answer, '');
  assert.deepEqual(parsed.reasoning, []);
});
