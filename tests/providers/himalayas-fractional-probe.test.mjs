import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/himalayas.mjs';

test('himalayas: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async () => {
      calls.push(1);
      const page = calls.length;
      return {
        jobs: [{
          title: `Role ${page}`,
          companyName: 'Acme',
          applicationLink: `https://himalayas.app/jobs/${page}`,
          locationRestrictions: [],
          pubDate: 1700000000,
        }],
      };
    },
  };
  const out = await provider.fetch({ provider: 'himalayas', name: 'Himalayas', q: 'engineer' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(out.length, 1);
});
