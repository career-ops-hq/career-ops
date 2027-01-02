import test from 'node:test';
import assert from 'node:assert/strict';

import { compressSharedContext } from '../lib/context-budget.mjs';

test('compressSharedContext removes one occurrence per selected duplicate section', () => {
  const shared = [
    '## Voice DNA',
    'AAA AAA AAA AAA',
    '',
    '## Voice DNA',
    'BBB BBB BBB BBB',
    '',
    '## Scoring System',
    'KEEP KEEP KEEP KEEP',
    '',
  ].join('\n');

  const { compressed, removed } = compressSharedContext(shared, 1);

  assert.equal(removed.length, 1);
  assert.equal(removed[0], 'Voice DNA');
  assert.ok(compressed.includes('AAA') !== compressed.includes('BBB'),
    'exactly one of the two duplicate sections must survive');
  assert.ok(compressed.includes('KEEP'), 'the P0 section must survive');
});
