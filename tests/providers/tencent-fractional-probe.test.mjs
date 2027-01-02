// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) must
// read one page. Before the fix, tencent kept the integer guard
// Number.isSafeInteger(probeLimit), so 0.5 fell through to Infinity and the walk
// read every page the entry budget allowed (up to the board's total).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import tencent from '../../providers/tencent.mjs';

const page = (n) => ({
  Data: {
    Count: 500,
    Posts: Array.from({ length: 100 }, (_, i) => ({
      RecruitPostName: `Role ${n}-${i}`,
      PostURL: `https://careers.tencent.com/jobdesc.html?postId=${n * 1000 + i}`,
      LocationName: 'Shenzhen',
      CountryName: 'China',
      LastUpdateTime: '2026年06月23日',
      Responsibility: 'x',
    })),
  },
});

test('tencent fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      return page(Number(new URL(url).searchParams.get('pageIndex')));
    },
  };
  const jobs = await tencent.fetch({ name: 'Tencent', provider: 'tencent' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0]).searchParams.get('pageIndex'), '1');
  assert.equal(jobs.length, 100);
  assert.equal(jobs[0].title, 'Role 1-0');
});
