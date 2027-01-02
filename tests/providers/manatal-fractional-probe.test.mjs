// tests/providers/manatal-fractional-probe.test.mjs — a positive fractional
// caller page bound (ctx.maxPages) is the narrowest walk: one page (the shared
// rule in _page-bound.mjs, #10656), not zero pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manatal from '../../providers/manatal.mjs';

test('a fractional ctx.maxPages (0.5) reads one page instead of zero pages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return { results: [{ id: 7, hash: 'abc123', position_name: 'Role One', location_display: 'Limassol, Cyprus', is_remote: true }], next: null };
    },
  };
  const jobs = await manatal.fetch({ name: 'Example Co', careers_url: 'https://www.careers-page.com/example-co' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
});
