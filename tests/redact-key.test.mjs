import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactKey } from '../lib/redact-key.mjs';

test('replaces every occurrence of the key', () => {
  assert.equal(redactKey('bad sk-abc and sk-abc again', 'sk-abc'), 'bad [REDACTED] and [REDACTED] again');
});

test('empty or missing key returns the text unchanged', () => {
  assert.equal(redactKey('nothing to hide', ''), 'nothing to hide');
  assert.equal(redactKey('nothing to hide', undefined), 'nothing to hide');
});

test('null/undefined text gives an empty string', () => {
  assert.equal(redactKey(null, 'sk-abc'), '');
  assert.equal(redactKey(undefined, 'sk-abc'), '');
});
