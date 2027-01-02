import pathlib

p = pathlib.Path('providers/onlyfy.mjs')
s = p.read_text()
old = "const ctxMax = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;"
new = "const ctxMax = Number.isFinite(ctx?.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : Infinity;"
assert s.count(old) == 1
p.write_text(s.replace(old, new))

TEST = r'''import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/onlyfy.mjs';

test('onlyfy: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async () => {
      calls.push(1);
      const page = calls.length;
      const jobsData = {
        data: [{
          id: page,
          title: `Role ${page}`,
          jobAdUrl: `https://exampleco.onlyfy.jobs/en/jobs/${page}`,
          publishedAt: '2026-12-01T00:00:00Z',
          cityName: 'Berlin',
          positionTypeName: 'Full-time',
        }],
        meta: { currentPage: page, totalPages: 5, itemsPerPage: 1, totalItems: 5 },
      };
      const chunk = `"jobsData":${JSON.stringify(jobsData)}`;
      return `<script>self.__next_f.push([1,${JSON.stringify(chunk)}])</script>`;
    },
  };
  const entry = { name: 'Example Onlyfy Co', careers_url: 'https://exampleco.onlyfy.jobs/en' };
  const jobs = await provider.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
});
'''
pathlib.Path('tests/providers/onlyfy-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
