import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerCurrent,
  createRun,
  currentQuestion,
  finishRun,
  isOutOfTime,
  paceAdvice,
  remainingMs,
  runProgress,
  RUN_STATUS,
  skipCurrent
} from '../sidepanel/lib/practice-run.js';

const QUESTIONS = [
  { number: 1, skill: 'percentages', stem: 'Q1', options: { A: 'a', B: 'b', C: 'c', D: 'd' }, answer: 'B', why: '' },
  { number: 2, skill: 'work rate', stem: 'Q2', options: { A: 'a', B: 'b', C: 'c', D: 'd' }, answer: 'C', why: '' },
  { number: 3, skill: 'work rate', stem: 'Q3', options: { A: 'a', B: 'b', C: 'c', D: 'd' }, answer: 'A', why: '' }
];

test('createRun starts on the first question with a single set-wide clock', () => {
  const run = createRun({ questions: QUESTIONS, minutes: 9, now: 1000 });
  assert.equal(run.status, RUN_STATUS.RUNNING);
  assert.equal(run.index, 0);
  assert.equal(currentQuestion(run).number, 1);
  assert.equal(run.totalMs, 9 * 60000);
  assert.equal(run.endsAt, 1000 + 9 * 60000);
});

test('createRun with no questions is empty, not running', () => {
  const run = createRun({ questions: [], minutes: 10 });
  assert.equal(run.status, RUN_STATUS.EMPTY);
  assert.equal(currentQuestion(run), null);
});

test('answerCurrent records the answer and advances', () => {
  const run = createRun({ questions: QUESTIONS, minutes: 9 });
  const next = answerCurrent(run, 'b');
  assert.equal(next.index, 1);
  assert.equal(next.answers['1'], 'B');
  assert.equal(currentQuestion(next).number, 2);
});

test('there is no going back: a submitted question cannot be changed', () => {
  let run = createRun({ questions: QUESTIONS, minutes: 9 });
  run = answerCurrent(run, 'B', 1);
  // A stale click carrying Q1's number must not answer Q2.
  const after = answerCurrent(run, 'C', 1);
  assert.equal(after.index, 1);
  assert.equal(after.answers['1'], 'B');
  assert.equal(after.answers['2'], undefined);
});

test('answerCurrent ignores a repeat answer for the same question', () => {
  // Simulate a double-click on the same option.
  let run = createRun({ questions: QUESTIONS, minutes: 9 });
  run = answerCurrent(run, 'B', 1);
  const afterFirst = run.index;
  const afterSecond = answerCurrent(run, 'B', 1);
  assert.equal(afterSecond.answers['1'], 'B');
  assert.equal(afterSecond.index, afterFirst);
  assert.equal(afterSecond.answers['2'], undefined);
});

test('answerCurrent accepts a click for the question actually on screen', () => {
  let run = createRun({ questions: QUESTIONS, minutes: 9 });
  run = answerCurrent(run, 'B', 1);
  const after = answerCurrent(run, 'C', 2);
  assert.equal(after.index, 2);
  assert.equal(after.answers['2'], 'C');
});

test('skipCurrent records a blank and advances', () => {
  const run = skipCurrent(createRun({ questions: QUESTIONS, minutes: 9 }));
  assert.equal(run.index, 1);
  assert.equal(run.answers['1'], '');
});

test('answering the last question finishes the run', () => {
  let run = createRun({ questions: QUESTIONS, minutes: 9 });
  run = answerCurrent(run, 'B');
  run = answerCurrent(run, 'C');
  assert.equal(run.status, RUN_STATUS.RUNNING);
  run = answerCurrent(run, 'A');
  assert.equal(run.status, RUN_STATUS.FINISHED);
  assert.equal(run.index, 3);
});

test('remainingMs counts down and never goes negative', () => {
  const run = createRun({ questions: QUESTIONS, minutes: 1, now: 0 });
  assert.equal(remainingMs(run, 0), 60000);
  assert.equal(remainingMs(run, 30000), 30000);
  assert.equal(remainingMs(run, 999999), 0);
});

test('isOutOfTime is true once the clock passes endsAt', () => {
  const run = createRun({ questions: QUESTIONS, minutes: 1, now: 0 });
  assert.equal(isOutOfTime(run, 59999), false);
  assert.equal(isOutOfTime(run, 60000), true);
});

test('finishRun forces the run to end', () => {
  const run = finishRun(createRun({ questions: QUESTIONS, minutes: 9 }));
  assert.equal(run.status, RUN_STATUS.FINISHED);
});

test('runProgress reports answered count and remaining questions', () => {
  let run = createRun({ questions: QUESTIONS, minutes: 9, now: 0 });
  run = answerCurrent(run, 'B');
  const progress = runProgress(run, 1000);
  assert.equal(progress.total, 3);
  assert.equal(progress.answered, 1);
  assert.equal(progress.remaining, 2);
  assert.equal(progress.index, 1);
});

test('runProgress flags urgency when time per question gets thin', () => {
  const run = createRun({ questions: QUESTIONS, minutes: 1, now: 0 });
  // 1 minute, 3 questions = 20s each exactly; 50s in leaves ~10s each.
  const progress = runProgress(run, 50000);
  assert.equal(progress.urgent, true);
});

test('runProgress is not urgent with time to spare', () => {
  const run = createRun({ questions: QUESTIONS, minutes: 9, now: 0 });
  const progress = runProgress(run, 0);
  assert.equal(progress.urgent, false);
});

test('paceAdvice tells the user to always pick something when urgent', () => {
  const run = createRun({ questions: QUESTIONS, minutes: 1, now: 0 });
  const advice = paceAdvice(runProgress(run, 50000), '0:10');
  assert.ok(advice.includes('Speed up'));
  assert.ok(advice.includes('blank is a wrong answer'));
});

test('paceAdvice is calm when there is time', () => {
  const run = createRun({ questions: QUESTIONS, minutes: 9, now: 0 });
  const advice = paceAdvice(runProgress(run, 0), '9:00');
  assert.ok(advice.includes('9:00 left'));
  assert.ok(!advice.includes('Speed up'));
});

test('paceAdvice handles an empty run', () => {
  assert.ok(paceAdvice(runProgress(createRun({ questions: [] })), '0:00').includes('No questions'));
});
