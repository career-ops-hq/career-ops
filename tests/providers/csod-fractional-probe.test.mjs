import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/csod.mjs';

test('csod: a fractional ctx.maxPages reads one page', async () => {
  let searchCalls = 0;
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async () => '<script>"token":"eyJhbGciOiJIUzI1NiJ9.eyJ0IjoxfQ.sig"</script>',
    fetchJson: async () => {
      searchCalls++;
      const requisitions = Array.from({ length: 25 }, (_, i) => ({
        requisitionId: `${searchCalls}-${i}`,
        displayJobTitle: `Role ${i}`,
        locations: [{ city: 'Bremen', country: 'DE' }],
        postingEffectiveDate: '1/2/2026',
      }));
      return { data: { totalCount: 500, requisitions } };
    },
  };
  const entry = { name: 'CSOD', api: 'https://career-acme.csod.com/ux/ats/careersite/4/home?c=career-acme' };
  const jobs = await provider.fetch(entry, ctx);
  assert.equal(searchCalls, 1);
  assert.equal(jobs.length, 25);
});
