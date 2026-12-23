// tests/providers/getonbrd-probe-bound.test.mjs — a health probe reads one page.
//
// verify-portals passes ctx.maxPages to read a single page per category. getonbrd
// ignored it and walked its full max_pages for every category, so a probe cost up
// to 12 x 3 requests instead of 12 x 1.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — getonbrd probe bound');

try {
  const getonbrd = (await import(pathToFileURL(join(ROOT, 'providers/getonbrd.mjs')).href)).default;

  const item = (id) => ({
    attributes: { title: `Role ${id}`, remote: true, published_at: 1780000000 },
    links: { public_url: `https://www.getonbrd.com/jobs/role-${id}` },
  });
  const fullPage = (n) => ({ data: Array.from({ length: 100 }, (_, i) => item(`${n}-${i}`)) });

  {
    let calls = 0;
    const ctx = { fetchJson: async () => { calls += 1; return fullPage(calls); }, maxPages: 1 };
    await getonbrd.fetch({ provider: 'getonbrd', categories: 'programming', max_pages: 3 }, ctx);
    if (calls === 1) pass('getonbrd reads one page per category when a probe asks for one');
    else fail(`getonbrd made ${calls} requests for a one-page probe`);
  }

  {
    let calls = 0;
    const ctx = { fetchJson: async () => { calls += 1; return fullPage(calls); } };
    await getonbrd.fetch({ provider: 'getonbrd', categories: 'programming', max_pages: 2 }, ctx);
    if (calls === 2) pass('getonbrd still walks max_pages for a normal scan');
    else fail(`getonbrd made ${calls} requests for max_pages: 2`);
  }

  {
    let calls = 0;
    const ctx = { fetchJson: async () => { calls += 1; return fullPage(calls); }, maxPages: 5 };
    await getonbrd.fetch({ provider: 'getonbrd', categories: 'programming', max_pages: 2 }, ctx);
    if (calls === 2) pass('a probe bound wider than the entry keeps the entry bound');
    else fail(`getonbrd made ${calls} requests for max_pages: 2 with a probe of 5`);
  }
} catch (e) {
  fail(`getonbrd probe bound tests crashed: ${e.message}`);
}
