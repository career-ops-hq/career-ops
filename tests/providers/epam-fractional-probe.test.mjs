import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/epam.mjs';

test('epam: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async () => {
      calls.push(1);
      const page = calls.length - 1;
      const jobs = Array.from({ length: 50 }, (_, i) => ({
        name: `Role ${page}-${i}`,
        seo: { url: `/en/vacancy/role-${page}-${i}_en` },
        city: [{ name: 'Berlin', country: { name: 'Germany' } }],
        vacancy_type: 'Office',
      }));
      return { data: { total: 5000, jobs } };
    },
  };
  const out = await provider.fetch({ name: 'EPAM Systems' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(out.length, 50);
});
