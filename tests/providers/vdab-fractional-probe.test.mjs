// A positive fractional ctx.maxPages (a health-probe bound such as 0.5) is a
// probe. Before the fix, vdab checked Number.isInteger(ctx?.maxPages), so 0.5
// was read as a real scan and the keyword loop paged up to
// MAX_PAGES_PER_KEYWORD (50).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vdab from '../../providers/vdab.mjs';

test('vdab fetch reads one page for a positive fractional ctx.maxPages', async () => {
  const pages = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    fetchJson: async (_url, opts) => {
      const pagina = JSON.parse(opts.body).pagina;
      pages.push(pagina);
      return {
        resultaten: [{
          id: { id: String(1000 + pagina) },
          vacaturefunctie: { naam: `Role ${pagina}` },
          vacatureBedrijfsnaam: 'Acme',
        }],
      };
    },
  };
  const entry = { name: 'VDAB', provider: 'vdab', vdab: { keywords: ['python'], size: 1 } };
  const jobs = await vdab.fetch(entry, ctx);
  assert.equal(pages.length, 1);
  assert.equal(pages[0], 0);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Role 0');
});
