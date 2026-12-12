import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatClock, paceMessageText, timerNumbers } from '../sidepanel/lib/timer-utils.js';

test('formatClock renders m:ss and clamps negatives', () => {
  assert.equal(formatClock(30 * 60000), '30:00');
  assert.equal(formatClock(61000), '1:01');
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(-5000), '0:00');
});

test('timerNumbers derives remaining/elapsed for a running timer', () => {
  const state = { status: 'running', totalMs: 60000, remainingMs: 60000, endsAt: 100000 };
  assert.deepEqual(timerNumbers(state, 70000), { remainingMs: 30000, elapsedMs: 30000 });
});

test('timerNumbers uses stored remaining when paused', () => {
  const state = { status: 'paused', totalMs: 60000, remainingMs: 45000, endsAt: null };
  assert.deepEqual(timerNumbers(state, 999999), { remainingMs: 45000, elapsedMs: 15000 });
});

test('pace messages: idle prompt, ahead, on pace, behind', () => {
  assert.match(
    paceMessageText({ status: 'idle', totalMs: 0, elapsedMs: 0, totalQuestions: 0, currentQuestion: 0 }),
    /Set a timer/
  );
  const base = { status: 'running', totalMs: 60000, totalQuestions: 10 };
  assert.match(paceMessageText({ ...base, elapsedMs: 6000, currentQuestion: 3 }), /ahead of a steady pace/);
  assert.match(paceMessageText({ ...base, elapsedMs: 30000, currentQuestion: 5 }), /around a steady pace/);
  assert.match(paceMessageText({ ...base, elapsedMs: 54000, currentQuestion: 2 }), /No panic needed/);
});
