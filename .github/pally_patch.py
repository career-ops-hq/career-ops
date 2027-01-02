from pathlib import Path

p = Path("providers/smartrecruiters.mjs")
s = p.read_text()
old = "const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;"
new = "const probing = Number.isFinite(ctx?.maxPages) && ctx.maxPages > 0;"
assert old in s, "probe check not found"
p.write_text(s.replace(old, new, 1))

t = Path("tests/providers/smartrecruiters-fractional-probe.test.mjs")
ts = t.read_text()
assert "skips detail enrichment" not in ts
extra = '''

test('smartrecruiters fractional-bound probe skips detail enrichment', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      if (url.includes('/postings/')) return { jobAd: { sections: { jobDescription: '<p>Detail</p>' } } };
      return {
        content: Array.from({ length: 100 }, (_, i) => ({ id: `p1-${i}`, name: `Role ${i}` })),
        totalFound: 5000,
      };
    },
  };
  const jobs = await smartrecruiters.fetch({ ...ENTRY, smartrecruiters: { fetchDetails: true } }, ctx);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('/postings?'));
  assert.equal(jobs.length, 100);
});

test('smartrecruiters real scan still enriches details when fetchDetails is on', async () => {
  const calls = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url) => {
      calls.push(url);
      if (url.includes('/postings/')) return { jobAd: { sections: { jobDescription: '<p>Detail</p>' } } };
      return {
        content: [{ id: 'p1-0', name: 'Role 0' }],
        totalFound: 1,
      };
    },
  };
  const jobs = await smartrecruiters.fetch({ ...ENTRY, smartrecruiters: { fetchDetails: true, detailLimit: 5 } }, ctx);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes('/postings/p1-0'));
  assert.equal(jobs.length, 1);
});
'''
t.write_text(ts + extra)
