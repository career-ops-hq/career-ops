// tests/liveness-banner-clause-performance.test.mjs — a page carrying many
// closure banners must classify in one pass.
//
// firstStatedMatch rebuilt the opener-joined clause text for every closure
// match, so the cost grew with the number of banners times the page length:
// 5,000 banners in 170 KB took 12 s. The browser passes page text without a
// length cap, so one page could block the event loop (CodeRabbit on #8956).
//
// Run:  node --test tests/liveness-banner-clause-performance.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

test('5,000 closure banners in 170 KB classify in one pass', () => {
  const body = 'until\njob is no longer available.\n'.repeat(5_000);
  const started = performance.now();
  const verdict = classifyLiveness({
    status: 200,
    finalUrl: 'https://careers.example.com/job/123',
    bodyText: body,
    applyControls: [],
  });
  const ms = performance.now() - started;
  // The "until" opens the clause, so these banners state a condition, not a closure.
  assert.notEqual(verdict.result, 'expired');
  assert.ok(ms < 1_500, `5,000 banners took ${Math.round(ms)}ms, expected a single pass`);
});
