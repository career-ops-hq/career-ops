import assert from 'node:assert/strict';
import test from 'node:test';
import { readGlobalScore } from '../lib/eval-evidence.mjs';

test('readGlobalScore reads a title-case Score label', () => {
  assert.equal(readGlobalScore('# Evaluation\n\nScore: 4.2/5\n\n**Decision:** Apply'), 4.2);
});

test('readGlobalScore still reads the upper- and lower-case labels', () => {
  assert.equal(readGlobalScore('SCORE: 3.5/5'), 3.5);
  assert.equal(readGlobalScore('score: 2,4'), 2.4);
  assert.equal(readGlobalScore('**Score:** 1.8/5'), 1.8);
});
