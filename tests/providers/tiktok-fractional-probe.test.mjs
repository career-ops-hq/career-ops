import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/tiktok.mjs';

const PAGE_SIZE = 100;

test('tiktok: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async () => {
      calls.push(1);
      const page = calls.length - 1;
      const job_post_list = Array.from({ length: PAGE_SIZE }, (_, i) => ({
        id: `${page}-${i}`,
        title: `Role ${i}`,
        city_info: { en_name: 'Singapore' },
      }));
      return { code: 0, message: 'ok', data: { count: 5000, job_post_list } };
    },
  };
  const jobs = await provider.fetch({ name: 'TikTok', careers_url: 'https://lifeattiktok.com/' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, PAGE_SIZE);
});
