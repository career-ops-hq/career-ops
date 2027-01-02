// tests/providers/recman-fractional-probe.test.mjs — a positive fractional
// caller page bound (ctx.maxPages) is the narrowest walk: one page (the shared
// rule in _page-bound.mjs, #10656), not zero pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import recman from '../../providers/recman.mjs';

const ORIGIN = 'https://acme.recman.io';
const sitemap = (ids) => `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${ids.map((id) => `<url><loc>${ORIGIN}/job/${id}</loc></url>`).join('')}</urlset>`;
const posting = (id) => `<html><head><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: `Welder ${id}`, jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Gilching', addressCountry: 'DE' } }, identifier: { '@type': 'PropertyValue', value: String(id) } })}</script></head></html>`;

test('a fractional ctx.maxPages (0.5) reads one posting page instead of zero', async () => {
  const calls = [];
  const ctx = {
    maxPages: 0.5,
    sleep: async () => {},
    async fetchText(url) {
      calls.push(url);
      if (url === `${ORIGIN}/sitemap.xml`) return sitemap(['1', '2', '3']);
      const id = url.match(/\/job\/(\d+)$/)?.[1];
      return posting(id);
    },
  };
  const jobs = await recman.fetch({ name: 'Acme', careers_url: `${ORIGIN}/jobs` }, ctx);
  assert.deepEqual(calls, [`${ORIGIN}/sitemap.xml`, `${ORIGIN}/job/3`]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Welder 3');
});
