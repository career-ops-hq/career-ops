import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePriorityOverrides } from '../prescore.mjs';

test('a priority entry without a letter is not a company', () => {
  const brief = '## Priority override list\n- ---\n- 42\n- ***\n- Acme\n- 3M\n';
  assert.deepEqual(parsePriorityOverrides(brief), ['Acme', '3M']);
});
