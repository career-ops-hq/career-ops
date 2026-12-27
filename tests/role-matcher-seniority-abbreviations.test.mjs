import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleFuzzyMatch } from '../role-matcher.mjs';

test('an abbreviated junior title is not the senior or plain title', () => {
  assert.equal(roleFuzzyMatch('Jr. Data Engineer', 'Senior Data Engineer'), false);
  assert.equal(roleFuzzyMatch('Jr. Data Engineer', 'Data Engineer'), false);
  assert.equal(roleFuzzyMatch('Jr Data Engineer', 'Data Engineer'), false);
});

test('an abbreviated title reads the same as the spelled-out one', () => {
  assert.equal(roleFuzzyMatch('Jr. Data Engineer', 'Junior Data Engineer'), true);
  assert.equal(roleFuzzyMatch('Sr. Data Engineer', 'Senior Data Engineer'), true);
  assert.equal(roleFuzzyMatch('Snr Data Engineer', 'Senior Data Engineer'), true);
});

test('an abbreviated senior title still differs from another stated level', () => {
  assert.equal(roleFuzzyMatch('Sr. Data Engineer', 'Principal Data Engineer'), false);
  assert.equal(roleFuzzyMatch('Sr. Data Engineer', 'Junior Data Engineer'), false);
});

test('a lone senior word is still a loose rewrite of one opening', () => {
  assert.equal(roleFuzzyMatch('Sr. Data Engineer', 'Data Engineer'), true);
});
