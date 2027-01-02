import pathlib

p = pathlib.Path('providers/taleo.mjs')
s = p.read_text()
old1 = "Number.isInteger(ctx.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : MAX_PAGES_CAP"
new1 = "Number.isFinite(ctx.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : MAX_PAGES_CAP"
assert s.count(old1) == 1
s = s.replace(old1, new1)
old2 = "const probing = Number.isInteger(ctx.maxPages) && ctx.maxPages > 0;"
new2 = "const probing = Number.isFinite(ctx.maxPages) && ctx.maxPages > 0;"
assert s.count(old2) == 1
s = s.replace(old2, new2)
p.write_text(s)

TEST = r'''import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/taleo.mjs';

test('taleo: a fractional ctx.maxPages reads one page', async () => {
  const searchCalls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async () => '<input name="portal" value="12345">',
    fetchJson: async (url) => {
      searchCalls.push(url);
      const page = searchCalls.length;
      const requisitionList = Array.from({ length: 20 }, (_, i) => ({
        contestNo: `${page}-${i}`,
        column: [{ value: `Role ${page}-${i}` }, { value: 'Toronto' }],
      }));
      return { requisitionList, pagingData: { totalCount: 100 } };
    },
  };
  const entry = { name: 'Taleo', careers_url: 'https://acme.taleo.net/careersection/external/jobsearch.ftl' };
  const jobs = await provider.fetch(entry, ctx);
  assert.equal(searchCalls.length, 1);
  assert.equal(jobs.length, 20);
});
'''
pathlib.Path('tests/providers/taleo-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
