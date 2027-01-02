import pathlib

p = pathlib.Path('providers/umantis.mjs')
s = p.read_text()
old = "const ctxMax = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;"
new = "const ctxMax = Number.isFinite(ctx?.maxPages) && ctx.maxPages > 0 ? Math.max(1, Math.floor(ctx.maxPages)) : Infinity;"
assert s.count(old) == 1
p.write_text(s.replace(old, new))

TEST = r'''import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/umantis.mjs';

function navAttr(nextPage) {
  const data = { NextLink: { FieldIsActive: 1, EnhancedUrl: `?tc1=p${nextPage}&_search_token1=9` } };
  return JSON.stringify(data).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

test('umantis: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchText: async () => {
      calls.push(1);
      const page = calls.length;
      return `<div class="HSTable"><a class="HSTableLinkSubTitle" href="/Vacancies/${page}/Description/1">Role ${page}</a></div>`
        + `<table-navigation initial-data-string="${navAttr(page + 1)}"></table-navigation>`;
    },
  };
  const entry = { name: 'Umantis Co', careers_url: 'https://recruitingapp-1234.de.umantis.com/Jobs/All' };
  const jobs = await provider.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
});
'''
pathlib.Path('tests/providers/umantis-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
