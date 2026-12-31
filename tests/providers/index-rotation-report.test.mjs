import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexUnsearchedLine } from '../../lib/career-ops-index.mjs';

test('the next keyword and coverage use the same window after the list shrinks', () => {
  const positive = Array.from({ length: 30 }, (_, i) => `Keyword${String(i + 1).padStart(2, '0')}`);
  const config = { title_filter: { positive } };
  for (const saves of [false, true]) {
    const report = (nextStartAt) => indexUnsearchedLine(config, { othersUseAll: true, saves, nextStartAt });
    assert.equal(report(54), report(24));
    assert.match(report(54), saves
      ? /the next scan starts at "Keyword25"/
      : /the next scan would start at "Keyword25"/);
  }
});
