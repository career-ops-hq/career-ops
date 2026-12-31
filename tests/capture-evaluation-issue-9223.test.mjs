import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_CLIS } from '../lib/agent-cli.mjs';
import { CAPTURE_EVAL_CLIS } from '../lib/capture-evaluation.mjs';

test('capture evaluations have read-only fences for every supported CLI', () => {
  const unfenced = AGENT_CLIS.filter((cli) => !Object.hasOwn(CAPTURE_EVAL_CLIS, cli));
  assert.deepEqual(unfenced, []);
});
