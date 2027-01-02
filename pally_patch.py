import pathlib

p = pathlib.Path('providers/tiktok.mjs')
s = p.read_text()
old = "Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity"
new = "Number.isFinite(ctx?.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : Infinity"
assert s.count(old) == 1
p.write_text(s.replace(old, new))

TEST = r'''import test from 'node:test';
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
'''
pathlib.Path('tests/providers/tiktok-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
