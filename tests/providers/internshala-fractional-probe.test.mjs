// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, internshala set pages = Math.min(entry max, 0.5)
// and its page-1 loop ran zero times: no request, empty board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import internshala from '../../providers/internshala.mjs';

test('internshala fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async (url, opts) => {
      calls.push({ url, opts });
      return JSON.stringify({ internship_list_html: '' });
    },
  };
  const jobs = await internshala.fetch({ name: 'Internshala' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://internshala.com/jobs_ajax/page-1');
  assert.equal(calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 0);
});
