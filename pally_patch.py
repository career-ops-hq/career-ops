import pathlib

p = pathlib.Path('providers/join.mjs')
s = p.read_text()
old = "    const ctxMaxPages = Number(ctx?.maxPages);\n    const ctxCap = ctxMaxPages > 0 ? ctxMaxPages : Infinity;"
new = "    const rawCtxMax = Number(ctx?.maxPages);\n    const ctxCap = Number.isFinite(rawCtxMax) && rawCtxMax > 0 ? Math.max(1, Math.floor(rawCtxMax)) : Infinity;"
assert s.count(old) == 1
p.write_text(s.replace(old, new))

TEST = r'''import test from 'node:test';
import assert from 'node:assert/strict';
import provider from '../../providers/join.mjs';

test('join: a fractional ctx.maxPages reads one page', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async () => {
      calls.push(1);
      const page = calls.length;
      return {
        data: {
          publicJobs: {
            items: [{ id: page, title: `Role ${page}`, createdAt: '2026-12-01T00:00:00Z', descriptionHtml: '<p>x</p>' }],
            pageInfo: { pageCount: 5 },
          },
        },
      };
    },
  };
  const entry = { name: 'Acme', careers_url: 'https://join.com/companies/acme', company_id: 7 };
  const jobs = await provider.fetch(entry, ctx);
  assert.equal(calls.length, 1);
  assert.equal(jobs.length, 1);
});
'''
pathlib.Path('tests/providers/join-fractional-probe.test.mjs').write_text(TEST)

for f in ['.github/workflows/pally-tmp.yml', 'pally_patch.py']:
    pathlib.Path(f).unlink(missing_ok=True)
