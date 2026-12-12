import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JobTracker } from '../sidepanel/lib/jobs.js';
import { splitSentences } from '../sidepanel/lib/speech-chunks.js';
import { canStartEnable, nextTabToolState } from '../sidepanel/lib/tab-state.js';

test('JobTracker: only the most recent job is latest', () => {
  const tracker = new JobTracker();
  const first = tracker.begin();
  assert.equal(tracker.isLatest(first), true);
  const second = tracker.begin();
  assert.equal(tracker.isLatest(first), false);
  assert.equal(tracker.isLatest(second), true);
  tracker.invalidate();
  assert.equal(tracker.isLatest(second), false);
});

test('tab tool state machine: starting guards double enable', () => {
  assert.equal(canStartEnable('off'), true);
  assert.equal(canStartEnable('on'), true);
  assert.equal(canStartEnable('starting'), false);

  assert.equal(nextTabToolState('off', 'enable-start'), 'starting');
  assert.equal(nextTabToolState('starting', 'enable-start'), 'starting');
  assert.equal(nextTabToolState('starting', 'ping-absent'), 'starting');
  assert.equal(nextTabToolState('starting', 'ping-present'), 'starting');
  assert.equal(nextTabToolState('starting', 'enable-success'), 'on');
  assert.equal(nextTabToolState('starting', 'enable-failure'), 'off');
  assert.equal(nextTabToolState('on', 'ping-absent'), 'off');
  assert.equal(nextTabToolState('off', 'ping-present'), 'on');
  assert.equal(nextTabToolState('on', 'disable'), 'off');
  assert.equal(nextTabToolState('bogus', 'unknown-event'), 'off');
});

test('splitSentences: empty and short text', () => {
  assert.deepEqual(splitSentences(''), []);
  assert.deepEqual(splitSentences('   '), []);
  assert.deepEqual(splitSentences('One. Two! Three?'), ['One. Two! Three?']);
});

test('splitSentences: packs sentences up to the limit, then splits', () => {
  const text = 'Alpha beta gamma delta. Epsilon zeta eta theta iota. Kappa lambda mu nu.';
  const chunks = splitSentences(text, 40);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 40, chunk);
  assert.equal(chunks.join(' '), text);
});

test('splitSentences: one over-long sentence is word-packed within the limit', () => {
  const text = `word ${'filler '.repeat(30)}end.`;
  const chunks = splitSentences(text, 40);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 40, chunk);
  assert.equal(chunks.join(' '), text.replace(/\s+/g, ' ').trim());
});
