import pathlib

p = pathlib.Path('providers/epam.mjs')
s = p.read_text()
old = "Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity"
new = "Number.isFinite(ctx?.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : Infinity"
assert s.count(old) == 1
p.write_text(s.replace(old, new))

TEST = r'''import test from 'node:test';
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
'''
pathlib.Path('tests/providers/epam-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
