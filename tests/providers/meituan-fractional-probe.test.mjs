// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, meituan kept the integer guard
// Number.isSafeInteger(ctx.maxPages), so 0.5 was not taken as a probe bound at
// all and the walk read every page of the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import meituan from '../../providers/meituan.mjs';

const ENTRY = { name: '美团', careers_url: 'https://zhaopin.meituan.com/web/social' };

test('meituan fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      const body = JSON.parse(opts.body);
      const pageNo = body.page.pageNo;
      calls.push({ url, pageNo });
      return {
        data: {
          page: { totalCount: 500 },
          list: Array.from({ length: 100 }, (_, i) => ({
            jobUnionId: String(pageNo * 1000 + i),
            name: `岗位 ${pageNo}-${i}`,
            cityList: [{ name: '北京市' }],
          })),
        },
      };
    },
  };
  const jobs = await meituan.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pageNo, 1);
  assert.equal(jobs.length, 100);
  assert.equal(jobs[0].title, '岗位 1-0');
});
