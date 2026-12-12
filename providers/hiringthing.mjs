// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HiringThing provider (`<board>.hiringthing.com`).
// Target list: `tracked_companies:` — one entry per employer board. A
// single-company ATS adapter reading the public, server-rendered careers page:
//
//   GET https://<board>.hiringthing.com/
//   → one `div.job-container[data-job-id]` per open posting, with the title in
//     `<h2>`, a link `/job/<id>/<slug>` and the location in `.job-location`.
//
// The whole open inventory is on that one page. robots.txt disallows /admin
// only. Boards that run a white-labelled custom domain are not claimed by
// `detect()` (nothing identifies them as HiringThing); only the vendor host is
// supported. The page also carries a long description teaser per posting; it
// is a teaser, not the full text, so no `description` is set. No detail pages
// are fetched.

import { decodeEntities } from './_html-entities.mjs';
import { HTML_TAG_RE } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

const HOST_RE = /^[a-z0-9][a-z0-9-]*\.hiringthing\.com$/;
const NON_BOARD_LABELS = new Set(['www', 'app', 'api', 'static', 'cdn', 'help', 'support', 'assets']);

/**
 * @param {any} entry
 * @returns {string | null}
 */
function resolveHost(entry) {
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try { parsed = new URL(raw.trim()); } catch { continue; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
    if (!HOST_RE.test(host) || NON_BOARD_LABELS.has(host.split('.')[0])) continue;
    return host;
  }
  return null;
}

/** @param {string} html */
const cellText = (html) => decodeEntities(html.replace(HTML_TAG_RE, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parse the careers page. Exported for unit tests.
 * `/job/<digits>` links present but no posting read throws (markup change); a
 * HiringThing page with neither is an empty board; any other page throws.
 * @param {string} html
 * @param {string} host
 * @param {string} companyName
 */
export function parseCareersPage(html, host, companyName) {
  if (typeof html !== 'string' || !/hiringthing|applicant-tracking/i.test(html)) {
    throw new Error(`hiringthing: ${companyName} did not return HiringThing markup`);
  }
  const linkCount = [...html.matchAll(/\bhref=["']\/job\/\d+/gi)].length;
  const jobs = [];
  const seen = new Set();
  const parts = html.split(/<div\b[^>]*\bclass=["']job-container["']/i).slice(1);
  for (const part of parts) {
    const cut = part.search(/<div\b[^>]*\bclass=["']job-description["']/i);
    const block = cut > 0 ? part.slice(0, cut) : part;
    const link = block.match(/\bhref=["']\/job\/(\d+)(?:\/([A-Za-z0-9-]+))?["']/);
    const payloadId = block.match(/\bdata-job-id=["'](\d+)["']/)?.[1];
    const id = payloadId ?? link?.[1];
    const title = cellText(block.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)?.[1] ?? '');
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const location = cellText(block.match(/<div\b[^>]*\bclass=["']job-location["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '');
    jobs.push({ title, url: `https://${host}/job/${id}${link && link[1] === id && link[2] ? `/${link[2]}` : ''}`, company: companyName, location,
      // The stable per-posting id is data-job-id; the link-derived fallback id carries no identity.
      ...(payloadId ? { listingIdentity: { ats_provider: 'hiringthing', board_slug: host.split('.')[0], posting_id: payloadId } } : {}),
    });
  }
  if (linkCount > 0 && jobs.length === 0) {
    throw new Error(`hiringthing: ${companyName} listed ${linkCount} posting links but no posting could be read — markup changed?`);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'hiringthing',

  detect(entry) {
    const host = resolveHost(entry);
    return host ? { url: `https://${host}/` } : null;
  },

  async fetch(entry, ctx) {
    const host = resolveHost(entry);
    if (!host) throw new Error(`hiringthing: cannot derive a <board>.hiringthing.com host for ${entry?.name}`);
    const html = await fetchTextWithRetry(ctx, `https://${host}/`, { redirect: 'error' });
    return parseCareersPage(html, host, String(entry?.name || ''));
  },
};
