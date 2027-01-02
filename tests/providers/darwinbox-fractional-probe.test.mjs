// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, darwinbox set pagesToFetch = Math.min(maxPages, 0.5)
// and its 1-based page loop ran zero times: no request, empty board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import darwinbox from '../../providers/darwinbox.mjs';

const ENTRY = { name: 'Acme', careers_url: 'https://acme.darwinbox.in/ms/candidatev2/main/careers/allJobs' };

test('darwinbox fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      return {
        status: 'success',
        data: [{ id: 'a1', title: 'Engineer a1', jd: '', created_on: '2026-09-01T07:56:42.000Z' }],
        job_counts: 1,
      };
    },
  };
  const jobs = await darwinbox.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Engineer a1');
});
