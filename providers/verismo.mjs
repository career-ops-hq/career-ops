// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Verismo provider — a single-company ATS adapter for `tracked_companies:`.
// Verismo (a Croatian/Nordic recruitment system) serves each tenant's open
// positions as a server-rendered table at `https://<tenant>.verismo.hr/jobs`;
// the whole board is in that one page (the table is sorted and filtered in the
// browser only), so a scan is a single request.
//
// Columns: title (linked to `/jobs/ad/<id>`), country, an optional region,
// place, last application date. The date is the application deadline, not a
// publication date, so no `postedAt` is set. There is no description.
//
// robots.txt: tenants publish `Disallow: /`. Source Indexing Policy rule 6
// makes robots.txt not a gate for a provider, which reads the one public page
// any visitor sees, once per scan, and nothing else.
//
// Empty vs broken: a Verismo page (marker `ucListAds` or the vendor's static
// host) with no ad links is an empty board; ad links present but no row parsed,
// or a page without the Verismo marker, throws.
//
//   - name: Example employer
//     careers_url: https://exampleco.verismo.hr/jobs

import { htmlToText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

const HOST_RE = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.verismo\.hr$/;
const VENDOR_LABELS = new Set(['www', 'static', 'app', 'api']);
const AD_HREF_RE = /href=(["'])\/jobs\/ad\/[A-Za-z0-9]{4,64}\1/;
const MARKER_RE = /ucListAds|verismohr\.com/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `https://<tenant>.verismo.hr`, from the first of `api` and `careers_url`
 * that names a usable tenant host; path, query and port are never read.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {string | null}
 */
export function resolveOrigin(entry) {
  for (const value of [entry?.api, entry?.careers_url]) {
    if (typeof value !== 'string' || !value.trim()) continue;
    let parsed;
    try {
      parsed = new URL(value.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const label = parsed.hostname.toLowerCase().match(HOST_RE)?.[1];
    if (label && !VENDOR_LABELS.has(label)) return `https://${label}.verismo.hr`;
  }
  return null;
}

/**
 * Parse the /jobs page.
 * @param {unknown} html
 * @param {string} origin
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseVerismoList(html, origin, company) {
  if (typeof html !== 'string' || !MARKER_RE.test(html)) {
    throw new Error('verismo: response is not a Verismo job list page');
  }
  const jobs = [];
  const seen = new Set();
  for (const row of html.split(/<tr[\s>]/i).slice(1)) {
    const link = row.match(/<a\b[^>]*href=(["'])(\/jobs\/ad\/[A-Za-z0-9]{4,64})\1[^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const title = htmlToText(link[3]);
    const url = `${origin}${link[2]}`;
    if (!title || seen.has(url)) continue;
    seen.add(url);
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => htmlToText(c[1]));
    // title | country | [region] | place | deadline: show place, region, country.
    const middle = cells.slice(1).filter((c) => c && !DATE_RE.test(c));
    jobs.push({ title, url, company, location: [...new Set(middle.reverse())].join(', ') });
  }
  if (!jobs.length && AD_HREF_RE.test(html)) {
    throw new Error('verismo: ad links found but no job row could be parsed (markup change?)');
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'verismo',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`verismo: no <tenant>.verismo.hr board in careers_url/api for ${entry?.name}`);
    const html = await fetchTextWithRetry(ctx, `${origin}/jobs`, { redirect: 'error' });
    return parseVerismoList(html, origin, typeof entry?.name === 'string' ? entry.name.trim() : '');
  },
};
