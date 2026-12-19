// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { decodeEntities } from './_html-entities.mjs';
import { visibleText } from './_html-to-text.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';

// CAI Labs provider — single-company careers site for the French photonics /
// laser-communications startup (www.cailabs.com). No third-party ATS is
// involved, so none of the feed-based providers match.
//
// Target list: tracked_companies (one entry per employer; reference
// providers/ibm.mjs and providers/dassault.mjs).
//
// The board is one server-rendered page, `/fr/nos-offres-demploi/`, whose
// postings sit in `<article>` blocks: an `<h3>` title, a `<span class="address">`
// location, and an `<a href>` posting link. One list request per scan, no auth.
//
//   - `requireMarkup` equivalent: a page that carries the CAI Labs host but no
//     `<article>` blocks is a markup change → throw, not an empty board.
//   - A page with zero `<article>` blocks is a genuinely empty board → [].
//
// Detail enrichment is opt-in (providers/ADDING_A_PROVIDER.md): with
// `cailabs.fetchDetails: true` the provider reads each posting's page for a
// description, capped at `cailabs.detailLimit` requests (default 25) and
// skipped while a health probe runs. Enrichment failure is never fatal.
//
// Wiring (a single employer, so it goes under tracked_companies:):
//   - name: CAI Labs
//     careers_url: https://www.cailabs.com/fr/nos-offres-demploi/
//     cailabs:
//       fetchDetails: true   # optional: read each posting's page for a description
//       detailLimit: 25      # optional max detail requests when fetchDetails=true (1-100)

const LIST_URL = 'https://www.cailabs.com/fr/nos-offres-demploi/';
const ALLOWED_HOST = 'www.cailabs.com';
const DETAIL_PACE_MS = 250;

/**
 * Reject anything that is not an HTTPS URL on the CAI Labs host. Detail URLs
 * come out of the listing page, i.e. from remote content, so they are
 * validated before being fetched (see assertGreenhouseUrl for the pattern).
 * @param {string} url
 */
export function assertCailabsUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`cailabs: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`cailabs: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== ALLOWED_HOST) {
    throw new Error(`cailabs: untrusted hostname "${parsed.hostname}" — must be ${ALLOWED_HOST}`);
  }
  return url;
}

/**
 * Parse the CAI Labs listing page into postings.
 *
 * The page is a server-rendered list of `<article>` blocks. Each block carries
 * an `<h3>` title, an optional `<span class="address">` location, and an
 * `<a href>` posting link. A page that carries the host but no article blocks
 * is a markup change → throw. A page with zero article blocks is an empty
 * board → [].
 *
 * @param {unknown} html
 * @param {string} company
 * @returns {Job[]}
 */
export function parseCailabsListing(html, company) {
  const source = String(html ?? '');
  if (!source.trim()) {
    throw new Error('cailabs: empty careers page');
  }
  if (!/cailabs\.com/i.test(source)) {
    throw new Error('cailabs: page does not look like a CAI Labs careers page (no cailabs.com marker)');
  }
  if (!/<a[^>]+href=/i.test(source)) {
    // No navigable links at all: a WAF/block page or a non-listing page that
    // merely echoes the hostname. Throw instead of silently returning [].
    throw new Error('cailabs: page has no navigable links — not a real listing page');
  }

  const articles = [...source.matchAll(/<article[^>]*>([\s\S]*?)<\/article>/gi)];
  if (articles.length === 0) {
    // No article blocks. Check whether this page carries posting-shaped links
    // (job-detail anchors). If it does, the markup changed but the board is
    // not empty — throw instead of silently returning []. Otherwise it's a
    // genuinely empty board → [].
    const postingLinks = source.match(/<a[^>]+href="[^"]*(?:offre|job|career)[^"]*"/gi);
    if (postingLinks && postingLinks.length > 0) {
      throw new Error('cailabs: posting links present but no <article> blocks parsed — markup change');
    }
    return [];
  }

  const jobs = [];
  const seen = new Set();
  for (const [, body] of articles) {
    const titleM = body.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const locM = body.match(/<span[^>]*class="[^"]*address[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const urlM = body.match(/href="([^"]+)"/i);
    if (!titleM || !urlM) continue;
    const title = visibleText(titleM[1]);
    if (!title) continue;
    let url = urlM[1].trim();
    if (!url.startsWith('http')) {
      // A relative link is resolved against the listing origin.
      try {
        url = new URL(url, LIST_URL).href;
      } catch {
        continue;
      }
    }
    if (seen.has(url)) continue;
    seen.add(url);
    const location = locM ? visibleText(locM[1]) : 'France';
    jobs.push({
      title,
      url,
      company,
      location,
      department: 'Photonics / Laser Comms',
    });
  }
  return jobs;
}

/**
 * Find the matching closing tag for an HTML opening tag at `startIndex`,
 * respecting nested tags of the same name. Returns the full matched region
 * [openTagStart, closeTagEnd] (end exclusive) or null when not found.
 * @param {string} source
 * @param {string} tagName
 * @param {number} startIndex
 * @returns {[number, number] | null}
 */
function findMatchingCloseTag(source, tagName, startIndex) {
  const openRe = new RegExp(`<${tagName}[^>]*>`, 'gi');
  const closeRe = new RegExp(`</${tagName}>`, 'gi');
  let depth = 0;
  let openStart = -1;
  let openEnd = -1;
  let lastIndex = startIndex;
  for (;;) {
    const m = openRe.exec(source);
    if (!m || m.index < startIndex) break;
    if (depth === 0) { openStart = m.index; openEnd = m.index + m[0].length; }
    depth++;
    openRe.lastIndex = m.index + m[0].length;
  }
  if (depth === 0) return null;
  closeRe.lastIndex = openEnd;
  for (;;) {
    const m = closeRe.exec(source);
    if (!m) break;
    depth--;
    if (depth === 0) return [openStart, m.index + m[0].length];
    closeRe.lastIndex = m.index + m[0].length;
  }
  return null;
}

/**
 * Read a posting's description from its detail page. Returns '' when the page
 * carries no recognisable body — enrichment is best-effort.
 * @param {unknown} html
 */
export function parseCailabsDetail(html) {
  const source = String(html ?? '');
  if (!source.trim()) return '';
  // Try containers in order, using nesting-aware extraction for article
  const divMatch = source.match(/<div[^>]*class="[^"]*(?:rich-text|description)[^"]*"[^>]*>/i);
  if (divMatch) {
    const match = findMatchingCloseTag(source, 'div', divMatch.index);
    if (match) return visibleText(source.slice(match[0], match[1]));
  }
  const mainMatch = source.match(/<main[^>]*>/i);
  if (mainMatch) {
    const match = findMatchingCloseTag(source, 'main', mainMatch.index);
    if (match) return visibleText(source.slice(match[0], match[1]));
  }
  const articleMatch = source.match(/<article[^>]*>/i);
  if (articleMatch) {
    const match = findMatchingCloseTag(source, 'article', articleMatch.index);
    if (match) return visibleText(source.slice(match[0], match[1]));
  }
  return '';
}

/** @param {any} entry */
function parseCailabsConfig(entry) {
  const cfg = (entry && entry.cailabs) || {};
  const n = Number(cfg.detailLimit);
  return {
    fetchDetails: cfg.fetchDetails === true,
    detailLimit: Number.isInteger(n) && n >= 1 && n <= 100 ? n : 25,
  };
}

/** @type {Provider} */
export default {
  id: 'cailabs',

  detect(entry) {
    if (entry?.provider === 'cailabs') return { url: LIST_URL };
    const raw = entry?.careers_url || '';
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && u.hostname === ALLOWED_HOST) return { url: LIST_URL };
    } catch {
      /* not a URL → no match */
    }
    return null;
  },

  async fetch(entry, ctx) {
    const listing = await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error' });
    const jobs = parseCailabsListing(listing, String(entry?.name ?? ''));

    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
    const { fetchDetails, detailLimit } = parseCailabsConfig(entry);
    if (!fetchDetails || probing) return jobs;

    let requests = 0;
    const detailCtx = {
      ...ctx,
      fetchText: async (url, opts) => {
        if (requests >= detailLimit) {
          const err = new Error('cailabs: detail request budget exhausted');
          err.status = 400;
          throw err;
        }
        requests++;
        return ctx.fetchText(url, opts);
      },
    };

    for (const job of jobs) {
      if (requests >= detailLimit) break;
      await sleep(DETAIL_PACE_MS, ctx);
      try {
        const description = parseCailabsDetail(
          await fetchTextWithRetry(detailCtx, assertCailabsUrl(job.url), { redirect: 'error' }),
        );
        if (description) job.description = description;
      } catch {
        // Detail enrichment is best-effort — keep the listing row.
      }
    }

    return jobs;
  },
};
