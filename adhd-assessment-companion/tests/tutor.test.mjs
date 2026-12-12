import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTutorMessages,
  detectAssessmentContext,
  parseOptionsInput,
  parseTutorReply,
  splitQuestionAndOptions,
  TUTOR_MODES
} from '../sidepanel/lib/tutor.js';

test('splitQuestionAndOptions separates a stem from A/B/C options', () => {
  const raw = [
    'Which of the following is NOT a primary reason?',
    'A) Speed',
    'B) Safety',
    'C) Privacy'
  ].join('\n');
  const { question, options } = splitQuestionAndOptions(raw);
  assert.equal(question, 'Which of the following is NOT a primary reason?');
  assert.equal(options.length, 3);
  assert.deepEqual(options[0], { label: 'A', text: 'Speed' });
  assert.deepEqual(options[2], { label: 'C', text: 'Privacy' });
});

test('splitQuestionAndOptions handles parenthesised and dotted labels', () => {
  const raw = 'Pick one.\n(A) first\nb. second';
  const { options } = splitQuestionAndOptions(raw);
  assert.equal(options.length, 2);
  assert.equal(options[0].label, 'A');
  assert.equal(options[1].label, 'B');
});

test('splitQuestionAndOptions treats a bare question as all-stem', () => {
  const { question, options } = splitQuestionAndOptions('What is 12 + 30?');
  assert.equal(question, 'What is 12 + 30?');
  assert.equal(options.length, 0);
});

test('splitQuestionAndOptions needs two options before it splits', () => {
  const { question, options } = splitQuestionAndOptions('Only one.\nA) lonely');
  assert.equal(options.length, 0);
  assert.ok(question.includes('A) lonely'));
});

test('parseOptionsInput accepts labelled and bare lines', () => {
  const options = parseOptionsInput('A) one\ntwo\n(3) three');
  assert.equal(options.length, 3);
  assert.equal(options[0].label, 'A');
  assert.equal(options[1].label, 'B');
  assert.equal(options[1].text, 'two');
  assert.equal(options[2].label, 'C');
});

test('parseOptionsInput returns empty for blank input', () => {
  assert.deepEqual(parseOptionsInput('   \n  '), []);
});

test('buildTutorMessages ANSWER mode asks for the answer first', () => {
  const messages = buildTutorMessages({
    question: 'What is 2 + 2?',
    options: [{ label: 'A', text: '4' }],
    mode: TUTOR_MODES.ANSWER
  });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.ok(messages[0].content.includes('ANSWER MODE'));
  assert.ok(messages[0].content.includes('state the answer first'));
  assert.ok(messages[1].content.includes('Question: What is 2 + 2?'));
  assert.ok(messages[1].content.includes('A) 4'));
});

test('buildTutorMessages COACH mode forbids giving the answer', () => {
  const messages = buildTutorMessages({
    question: 'What is 2 + 2?',
    mode: TUTOR_MODES.COACH
  });
  assert.ok(messages[0].content.includes('COACH MODE'));
  assert.ok(messages[0].content.includes('do NOT state the final answer'));
  assert.ok(messages[0].content.includes('NEXT STEP:'));
});

test('buildTutorMessages carries optional context', () => {
  const messages = buildTutorMessages({
    question: 'Q?',
    context: 'Studying for a numeracy test'
  });
  assert.ok(messages[1].content.includes('Context: Studying for a numeracy test'));
});

test('parseTutorReply reads a well-formed answer reply', () => {
  const raw = [
    'ANSWER: C) Privacy',
    'REASONING:',
    '- The question asks which one is NOT a reason',
    '- Speed and safety are both reasons',
    'KEY IDEA: Negation flips the test',
    'CONFIDENCE: high'
  ].join('\n');
  const parsed = parseTutorReply(raw);
  assert.equal(parsed.answer, 'C) Privacy');
  assert.equal(parsed.reasoning.length, 2);
  assert.equal(parsed.reasoning[0], 'The question asks which one is NOT a reason');
  assert.equal(parsed.keyIdea, 'Negation flips the test');
  assert.equal(parsed.confidence, 'high');
});

test('parseTutorReply reads a coach hint reply', () => {
  const raw = 'NEXT STEP: Read the word NOT and flip the test.\nCONFIDENCE: high';
  const parsed = parseTutorReply(raw);
  assert.equal(parsed.nextStep, 'Read the word NOT and flip the test.');
  assert.equal(parsed.answer, '');
});

test('parseTutorReply keeps a caveat and handles missing sections', () => {
  const parsed = parseTutorReply('ANSWER: 42\nCAVEAT: Assumes the first condition holds');
  assert.equal(parsed.answer, '42');
  assert.equal(parsed.caveat, 'Assumes the first condition holds');
  assert.equal(parsed.reasoning.length, 0);
});

test('parseTutorReply falls back to the first line as the answer', () => {
  const parsed = parseTutorReply('Just plain text with no labels.');
  assert.equal(parsed.answer, 'Just plain text with no labels.');
});

test('parseTutorReply on empty input returns empty fields', () => {
  const parsed = parseTutorReply('');
  assert.equal(parsed.answer, '');
  assert.equal(parsed.raw, '');
});

test('detectAssessmentContext flags TestGorilla hosts', () => {
  const result = detectAssessmentContext('https://app.testgorilla.com/assessment/abc');
  assert.equal(result.isLiveAssessment, true);
  assert.equal(result.kind, 'TestGorilla');
});

test('detectAssessmentContext flags other live assessment platforms', () => {
  assert.equal(detectAssessmentContext('https://www.hirevue.com/x').isLiveAssessment, true);
  assert.equal(detectAssessmentContext('https://app.shl-verify.com/y').isLiveAssessment, true);
});

test('detectAssessmentContext does not flag ordinary study sites', () => {
  assert.equal(detectAssessmentContext('https://en.wikipedia.org/wiki/Test').isLiveAssessment, false);
  assert.equal(detectAssessmentContext('https://www.testgorilla.com.evil.example/').isLiveAssessment, false);
  assert.equal(detectAssessmentContext('not a url').isLiveAssessment, false);
  assert.equal(detectAssessmentContext('').isLiveAssessment, false);
});
