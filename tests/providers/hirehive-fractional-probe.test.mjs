// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, hirehive took Math.min(entry max, 0.5) as its
// page count and its page-1 loop ran zero times: no request, empty board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import hirehive, { PAGE_SIZE } from '../../providers/hirehive.mjs';

const ORIGIN = 'https://acme.hirehive.com';

test('hirehive fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      return {
        meta: { page_size: PAGE_SIZE, page: 1, total_items: 1, total_pages: 1, has_next_page: false, has_previous_page: false },
        items: [
          {
            id: 'job_Ab12Cd',
            title: 'Role One',
            location: 'Berlin',
            country: { name: 'Germany', code: 'DE' },
            published_date: '2026-10-20T09:30:00Z',
            hosted_url: `${ORIGIN}/role-one-Ab12Cd`,
          },
        ],
      };
    },
  };
  const jobs = await hirehive.fetch({ name: 'Acme', careers_url: ORIGIN }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).searchParams.get('page'), '1');
  assert.equal(calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role One');
});
