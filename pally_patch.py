import pathlib

p = pathlib.Path('providers/himalayas.mjs')
s = p.read_text()
old = "const probeCap = Number.isInteger(ctx.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;"
new = "const probeCap = Number.isFinite(ctx.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : Infinity;"
assert s.count(old) == 1
p.write_text(s.replace(old, new))

TEST = r'''import test from 'node:test';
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
'''
pathlib.Path('tests/providers/himalayas-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
