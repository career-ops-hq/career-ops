import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutText } from '../lib/cut-text.mjs';

test('a negative limit returns no text instead of almost all of it', () => {
  assert.equal(cutText('hello', -1), '');
  assert.equal(cutText('hello', -5), '');
  assert.equal(cutText('hello', 0), '');
});

test('a surrogate pair is not split', () => {
  assert.equal(cutText('ab😀cd', 3), 'ab');
  assert.equal(cutText('ab😀cd', 4), 'ab😀');
  assert.equal(cutText('hello', 3), 'hel');
});
