// tests/providers/alibaba-fractional-probe.test.mjs — a positive fractional
// caller page bound (ctx.maxPages) is the narrowest walk: one page, not zero
// pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/alibaba.mjs';

const PAGE = {
  success: true,
  content: {
    totalCount: 1,
    datas: [{ id: 123456, name: '大模型工程师', workLocations: ['杭州'], publishTime: 1735689600000 }],
  },
};

test('a fractional ctx.maxPages (0.5) reads one page instead of zero pages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url, opts) => { calls.push({ url, opts }); return PAGE; },
  };
  const jobs = await provider.fetch({ name: 'Alibaba', careers_url: 'https://talent.alibaba.com/off-campus/position-list' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, '大模型工程师');
  assert.equal(jobs[0].url, 'https://talent.alibaba.com/off-campus/position-detail?positionId=123456');
});
