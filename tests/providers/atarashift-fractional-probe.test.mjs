// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, resolveMaxPages kept Number.isInteger(raw), so
// 0.5 fell back to DEFAULT_MAX_PAGES (100).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import atarashift from '../../providers/atarashift.mjs';

test('atarashift fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url) => {
      calls.push(url);
      const page = Number(new URL(url).searchParams.get('page'));
      const uuid = '00000000-0000-4000-8000-' + String(page).padStart(12, '0');
      return '<a href="/jobs/' + uuid + '"><h3>Role ' + page + '</h3><span>Acme</span></a>';
    },
  };
  const jobs = await atarashift.fetch({ name: 'Acme', careers_url: 'https://atarashift.com/jobs' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role 1');
});
