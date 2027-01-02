// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, feishu-jobs kept the integer guard
// Number.isSafeInteger(ctx.maxPages), so 0.5 was not taken as a probe bound at
// all and the walk read every page of the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import feishuJobs from '../../providers/feishu-jobs.mjs';

const ENTRY = { name: 'Example Labs', careers_url: 'https://example-labs.jobs.feishu.cn' };

test('feishu-jobs fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push({ url, offset: body.offset });
      return {
        code: 0,
        data: {
          count: 1000,
          job_post_list: Array.from({ length: 100 }, (_, i) => ({
            id: String(1000 + body.offset + i),
            title: `岗位 ${body.offset + i}`,
            city_list: [{ name: '北京' }],
          })),
        },
      };
    },
  };
  const jobs = await feishuJobs.fetch(ENTRY, ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].offset, 0);
  assert.equal(jobs.length, 100);
  assert.equal(jobs[0].title, '岗位 0');
});
