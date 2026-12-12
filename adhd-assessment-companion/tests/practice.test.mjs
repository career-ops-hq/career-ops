import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPracticeSetPrompt,
  OPTION_LABELS,
  parsePracticeSet,
  scorePractice,
  stripThinking,
  summariseRun,
  TEST_TYPES,
  testTypeById
} from '../sidepanel/lib/practice.js';

const SET = [
  'Q1 | percentages',
  'A shop raises a £200 jacket by 15%. What is the new price?',
  'A) £215',
  'B) £230',
  'C) £250',
  'D) £280',
  'ANSWER: B',
  'WHY: 200 x 1.15 = 230.',
  '===',
  'Q2 | work rate',
  'If 5 people paint a house in 8 days, how long for 10 people?',
  'A) 2 days',
  'B) 3 days',
  'C) 4 days',
  'D) 5 days',
  'ANSWER: C',
  'WHY: 5 x 8 = 40 person-days; 40 / 10 = 4 days.',
  '==='
].join('\n');

test('TEST_TYPES covers the cognitive formats used in hiring assessments', () => {
  const ids = TEST_TYPES.map((t) => t.id);
  for (const id of [
    'numerical', 'verbal', 'critical', 'logical', 'attention', 'problem',
    'abstract', 'spatial', 'reading', 'mathcalc', 'mathdouble', 'mathinter',
    'instructions', 'computational', 'rci', 'mechanical'
  ]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  for (const type of TEST_TYPES) {
    assert.ok(type.minutes >= 9 && type.minutes <= 13, `${type.id} minutes out of range`);
    assert.ok(type.count >= 12 && type.count <= 30, `${type.id} count out of range`);
    assert.ok(Array.isArray(type.skills) && type.skills.length >= 3, `${type.id} needs sub-skills`);
  }
});

test('TEST_TYPES clocks match the vendor pages', () => {
  // Verified against TestGorilla's own cognitive library page, Oct 2026.
  const expected = {
    problem: [9, 12],
    rci: [10, 30],
    abstract: [10, 15],
    critical: [12, 12],
    computational: [10, 12],
    mathinter: [10, 15],
    mechanical: [10, 21],
    attention: [12, 16],
    mathdouble: [10, 15],
    reading: [13, 12],
    spatial: [10, 12],
    numerical: [10, 12],
    verbal: [10, 15],
    logical: [10, 12],
    instructions: [10, 15]
  };
  for (const [id, [minutes]] of Object.entries(expected)) {
    const type = testTypeById(id);
    assert.ok(type, `missing ${id}`);
    assert.equal(type.minutes, minutes, `${id} clock`);
  }
});

test('testTypeById finds a type and returns null for junk', () => {
  assert.equal(testTypeById('numerical').name, 'Numerical reasoning');
  assert.equal(testTypeById('nope'), null);
});

test('buildPracticeSetPrompt asks for the right count and format', () => {
  const messages = buildPracticeSetPrompt({ testType: 'numerical', count: 5 });
  assert.equal(messages.length, 2);
  assert.ok(messages[0].content.includes('5 questions'));
  assert.ok(messages[0].content.includes('ANSWER: <A|B|C|D>'));
  assert.ok(messages[0].content.includes('WHY:'));
  assert.ok(messages[1].content.includes('5 Numerical reasoning questions'));
});

test('buildPracticeSetPrompt rejects an unknown test type', () => {
  assert.throws(() => buildPracticeSetPrompt({ testType: 'bogus', count: 5 }), /Unknown test type/);
});

test('parsePracticeSet reads questions, options, answers and skills', () => {
  const { questions, errors } = parsePracticeSet(SET, 2);
  assert.equal(errors.length, 0);
  assert.equal(questions.length, 2);
  assert.equal(questions[0].skill, 'percentages');
  assert.equal(questions[0].stem, 'A shop raises a £200 jacket by 15%. What is the new price?');
  assert.equal(questions[0].options.A, '£215');
  assert.equal(questions[0].options.D, '£280');
  assert.equal(questions[0].answer, 'B');
  assert.ok(questions[0].why.includes('230'));
  assert.equal(questions[1].skill, 'work rate');
});

test('parsePracticeSet strips reasoning tags and code fences', () => {
  const withThink = '<think>let me work it out</think>\n' + SET;
  const { questions } = parsePracticeSet(withThink, 2);
  assert.equal(questions.length, 2);
  assert.ok(!questions[0].stem.includes('think'));
});

test('stripThinking removes a closed reasoning block', () => {
  assert.equal(stripThinking('<think>hidden</think>visible'), 'visible');
});

test('stripThinking removes an unterminated reasoning block to the end', () => {
  assert.equal(stripThinking('<think>draft that never finished'), '');
});

test('stripThinking leaves a plain reply alone', () => {
  assert.equal(stripThinking('just text'), 'just text');
});

test('parsePracticeSet keeps the later version of a duplicated question', () => {
  // The model often drafts a question inside its reasoning block and then
  // rewrites it. The settled version must win.
  const duplicated = [
    'Q1 | percentages',
    'Draft stem',
    'A) 1',
    'B) 2',
    'C) 3',
    'D) 4',
    'ANSWER: A',
    'WHY: draft reason',
    '===',
    'Q1 | percentages',
    'Final stem',
    'A) 1',
    'B) 2',
    'C) 3',
    'D) 4',
    'ANSWER: C',
    'WHY: final reason',
    '==='
  ].join('\n');
  const { questions } = parsePracticeSet(duplicated, 1);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].stem, 'Final stem');
  assert.equal(questions[0].answer, 'C');
  assert.equal(questions[0].why, 'final reason');
});

test('parsePracticeSet sorts questions by number', () => {
  const outOfOrder = ['Q3 | c', 'Stem three', 'A) 1', 'B) 2', 'C) 3', 'D) 4', 'ANSWER: A', 'WHY: x', '===',
                      'Q1 | a', 'Stem one', 'A) 1', 'B) 2', 'C) 3', 'D) 4', 'ANSWER: A', 'WHY: y', '==='].join('\n');
  const { questions } = parsePracticeSet(outOfOrder, 2);
  assert.deepEqual(questions.map((q) => q.number), [1, 3]);
});

test('parsePracticeSet drops a question with missing options and reports it', () => {
  const broken = [
    'Q1 | percentages',
    'Stem only',
    'A) one',
    'ANSWER: A',
    'WHY: because.'
  ].join('\n');
  const { questions, errors } = parsePracticeSet(broken, 1);
  assert.equal(questions.length, 0);
  assert.ok(errors.some((e) => /of 4 options/.test(e)));
});

test('parsePracticeSet reports a missing answer letter', () => {
  const broken = ['Q1 | x', 'Stem', 'A) 1', 'B) 2', 'C) 3', 'D) 4', 'WHY: no letter'].join('\n');
  const { questions, errors } = parsePracticeSet(broken, 1);
  assert.equal(questions.length, 0);
  assert.ok(errors.some((e) => /no valid answer/.test(e)));
});

test('parsePracticeSet reports when fewer questions come back than asked', () => {
  const { errors } = parsePracticeSet(SET, 12);
  assert.ok(errors.some((e) => /Only 2 of 12/.test(e)));
});

test('scorePractice counts a skipped question as wrong', () => {
  const { questions } = parsePracticeSet(SET, 2);
  const score = scorePractice(questions, { 1: 'B' });
  assert.equal(score.total, 2);
  assert.equal(score.correctCount, 1);
  assert.equal(score.skippedCount, 1);
  assert.equal(score.wrongCount, 0);
  assert.equal(score.percent, 50);
  assert.equal(score.results[1].skipped, true);
  assert.equal(score.results[1].correct, false);
});

test('scorePractice counts a wrong answer as wrong', () => {
  const { questions } = parsePracticeSet(SET, 2);
  const score = scorePractice(questions, { 1: 'A', 2: 'C' });
  assert.equal(score.correctCount, 1);
  assert.equal(score.wrongCount, 1);
  assert.equal(score.skippedCount, 0);
  assert.equal(score.percent, 50);
});

test('scorePractice groups weak areas by skill, worst first', () => {
  const { questions } = parsePracticeSet(SET, 2);
  const score = scorePractice(questions, { 1: 'B' });
  assert.equal(score.weakAreas.length, 2);
  // "work rate" was skipped, so it scores 0 and sorts first.
  assert.equal(score.weakAreas[0].skill, 'work rate');
  assert.equal(score.weakAreas[0].percent, 0);
  assert.equal(score.weakAreas[0].skipped, 1);
  assert.equal(score.weakAreas[1].skill, 'percentages');
  assert.equal(score.weakAreas[1].percent, 100);
});

test('summariseRun names the weakest skill when a run is weak', () => {
  const { questions } = parsePracticeSet(SET, 2);
  // Q1 wrong, Q2 wrong (both answered, nothing skipped).
  const score = scorePractice(questions, { 1: 'A', 2: 'A' });
  const summary = summariseRun(score, testTypeById('numerical'));
  assert.ok(summary.includes('0 of 2'));
  assert.ok(summary.includes('percentages'));
});

test('summariseRun warns that a blank counts as wrong', () => {
  const { questions } = parsePracticeSet(SET, 2);
  const score = scorePractice(questions, { 1: 'B' });
  const summary = summariseRun(score, testTypeById('numerical'));
  assert.ok(summary.includes('blank counts as wrong'));
});

test('summariseRun handles an empty run', () => {
  assert.ok(summariseRun({ total: 0, correctCount: 0, skippedCount: 0, wrongCount: 0, percent: 0, weakAreas: [] }, null).includes('No questions'));
});

test('OPTION_LABELS is the expected four', () => {
  assert.deepEqual(OPTION_LABELS, ['A', 'B', 'C', 'D']);
});
