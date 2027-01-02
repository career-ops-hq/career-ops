import pathlib

p = pathlib.Path('providers/ibm.mjs')
s = p.read_text()
old = "Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity"
new = "Number.isFinite(ctx?.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : Infinity"
assert s.count(old) == 1
p.write_text(s.replace(old, new))

TEST = r'''import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/ibm.mjs';

const PAGE_SIZE = 30;

test('ibm: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async () => {
      calls.push(1);
      const page = calls.length - 1;
      const hits = Array.from({ length: PAGE_SIZE }, (_, i) => ({
        _source: { title: `Role ${page}-${i}`, url: `https://ibm.com/jobs/${page}-${i}` },
      }));
      return { hits: { hits } };
    },
  };
  const jobs = await provider.fetch({ name: 'IBM', ibm: {} }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, PAGE_SIZE);
});
'''
pathlib.Path('tests/providers/ibm-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
