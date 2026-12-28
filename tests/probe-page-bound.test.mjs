// tests/probe-page-bound.test.mjs — a health probe reads one page, not the entry's.
//
// verify-portals passes ctx.maxPages to read a single page per category. These
// three providers ignored it and walked their entry bound instead, so a probe
// cost 3, 5 and 5 requests where it should cost one. The cases here import
// nothing but the providers, so on a tree without the fix they fail as
// assertions rather than as an import error.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProviders — a probe reads one page');

try {
  const countRequests = async (provider, entry, ctx) => {
    let calls = 0;
    const counted = {
      ...ctx,
      fetchJson: async (...args) => { calls += 1; return ctx.fetchJson(...args); },
      fetchText: async (...args) => { calls += 1; return ctx.fetchText(...args); },
    };
    await provider.fetch(entry, counted);
    return calls;
  };

  {
    const getonbrd = (await import(pathToFileURL(join(ROOT, 'providers/getonbrd.mjs')).href)).default;
    const item = (id) => ({ attributes: { title: `Role ${id}`, remote: true }, links: { public_url: `https://www.getonbrd.com/jobs/role-${id}` } });
    const fullPage = (n) => ({ data: Array.from({ length: 100 }, (_, i) => item(`${n}-${i}`)) });
    let n = 0;
    const calls = await countRequests(getonbrd, { provider: 'getonbrd', categories: 'programming', max_pages: 3 }, {
      fetchJson: async () => { n += 1; return fullPage(n); },
      maxPages: 1,
    });
    if (calls === 1) pass('getonbrd reads one page for a probe');
    else fail(`getonbrd made ${calls} requests for a one-page probe (expected 1)`);
  }

  {
    const justjoin = (await import(pathToFileURL(join(ROOT, 'providers/justjoin.mjs')).href)).default;
    let n = 0;
    const calls = await countRequests(justjoin, { careers_url: 'https://justjoin.it/job-offers/all-locations', max_pages: 5 }, {
      fetchJson: async () => { n += 1; return { data: [{ slug: `acme-dev-${n}`, title: `Dev ${n}`, companyName: 'Acme' }], meta: { next: { cursor: n } } }; },
      maxPages: 1,
    });
    if (calls === 1) pass('justjoin reads one page for a probe');
    else fail(`justjoin made ${calls} requests for a one-page probe (expected 1)`);
  }

  {
    const nofluffjobs = (await import(pathToFileURL(join(ROOT, 'providers/nofluffjobs.mjs')).href)).default;
    let n = 0;
    const calls = await countRequests(nofluffjobs, { api: 'https://nofluffjobs.com/api/search/posting', max_pages: 5 }, {
      fetchJson: async () => { n += 1; return { postings: [{ title: `Job ${n}`, name: 'Acme', url: `acme-${n}` }], totalPages: 20 }; },
      maxPages: 1,
    });
    if (calls === 1) pass('nofluffjobs reads one page for a probe');
    else fail(`nofluffjobs made ${calls} requests for a one-page probe (expected 1)`);
  }
} catch (e) {
  fail(`probe page bound tests crashed: ${e.message}`);
}
