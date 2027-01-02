import pathlib

p = pathlib.Path('providers/senjob.mjs')
s = p.read_text()
old = "Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity"
new = "Number.isFinite(ctx?.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : Infinity"
assert s.count(old) == 1
p.write_text(s.replace(old, new))

TEST = r'''import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/senjob.mjs';

test('senjob: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async () => {
      calls.push(1);
      const page = calls.length;
      const id = page * 100 + 1;
      return `<table><tr><td><a href="https://senjob.com/jobseekers/role-${page}_e_${id}.html">Role ${page}</a><span style="display:none;">2026-12-01</span></td></tr></table>`;
    },
  };
  const jobs = await provider.fetch({ provider: 'senjob', name: 'Senjob' }, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
});
'''
pathlib.Path('tests/providers/senjob-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
