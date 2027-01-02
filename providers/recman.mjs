// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Recman provider — a single-company ATS adapter for `tracked_companies:`.
// Recman career sites live on `<tenant>.recman.io` (also `.recman.no` and
// `.recman.page`). The site's own job list is a single-page app that talks to
// a CSRF-bound API, so it is not read. What every tenant publishes without a
// session is `/sitemap.xml`, which names each open posting as `/job/<id>`,
// and each posting page carries a schema.org `JobPosting` JSON-LD block.
//
// The sitemap holds ids only, no titles, so the posting page IS the list
// read here: one request per posting, counted as one "page" of results.
// That is why the walk is bounded like a paginated one: `max_pages` on the
// entry (DEFAULT_MAX_PAGES when unset, MAX_PAGES_CAP at most) and
// `ctx.maxPages` both cap the number of posting pages read, newest id first,
// with a pause between pages. A board with more postings than the cap comes
// back marked truncated. Under a health probe (`ctx.maxPages: 1`) the sitemap
// plus one posting page is read, which proves both the sitemap and the
// JSON-LD path still work.
//
//   - name: Example employer
//     careers_url: https://exampleco.recman.io/jobs
//     max_pages: 50   # optional: posting pages read per scan (default 50, max 500)
//
// An unknown or closed posting (404/410) is skipped, a posting whose page has
// no JobPosting block is skipped, and any other failed page is counted: a
// board where postings were listed but none could be read throws, one where
// some failed comes back marked truncated.

import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { flattenJsonLd, isJobPosting } from './_json-ld.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const HOST_RE = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.recman\.(?:io|no|page)$/;
// Labels under recman.* that serve the vendor's own site, not a tenant board.
const VENDOR_LABELS = new Set(['www', 'app', 'api', 'cdn', 'cp-analytics', 'admin', 'support', 'static']);

const DEFAULT_MAX_PAGES = 50;
const MAX_PAGES_CAP = 500;
const INTER_PAGE_DELAY_MS = 1000;

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * `https://<tenant>.recman.<tld>` rebuilt from the host of `api` or
 * `careers_url`; the input's path, query and port are never read.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {{ origin: string, host: string } | null}
 */
export function resolveOrigin(entry) {
  const raw = [entry?.api, entry?.careers_url].find((v) => typeof v === 'string' && v.trim());
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  const label = host.match(HOST_RE)?.[1];
  if (!label || VENDOR_LABELS.has(label)) return null;
  return { origin: `https://${host}`, host };
}

/** @param {import('./_types.js').PortalEntry} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (!value || typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Posting ids from the sitemap, newest (highest) first. A non-empty body
 * that is not a sitemap throws; a sitemap without postings is an empty board.
 * @param {unknown} xml
 * @param {string} host
 * @returns {string[]}
 */
export function parseSitemapIds(xml, host) {
  if (typeof xml !== 'string' || !/<urlset\b/i.test(xml)) {
    throw new Error('recman: unexpected sitemap.xml response (expected an XML urlset)');
  }
  const ids = new Set();
  for (const m of xml.matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc\s*>/gi)) {
    let url;
    try {
      url = new URL(decodeEntities(m[1].trim()));
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== host) continue;
    const id = url.pathname.match(/^\/job\/(\d{1,12})\/?$/)?.[1];
    if (id) ids.add(id);
  }
  return [...ids].sort((a, b) => Number(b) - Number(a));
}

/** @param {any} address */
function locationFromAddress(address) {
  if (!address || typeof address !== 'object') return '';
  const country = typeof address.addressCountry === 'object' ? text(address.addressCountry?.name) : text(address.addressCountry);
  return [...new Set([text(address.addressLocality), text(address.addressRegion), country].filter(Boolean))].join(', ');
}

/**
 * The Job of one posting page, or null when the page has no JobPosting block
 * with a title.
 * @param {unknown} html
 * @param {string} origin
 * @param {string} id
 * @param {string} company
 * @param {string} [host] the board host, the listingIdentity namespace
 * @returns {import('./_types.js').Job | null}
 */
export function parsePosting(html, origin, id, company, host) {
  if (typeof html !== 'string') return null;
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let parsed;
    try {
      parsed = JSON.parse(m[1]);
    } catch {
      continue;
    }
    const posting = flattenJsonLd(parsed).find(isJobPosting);
    if (!posting) continue;
    const title = decodeEntities(text(posting.title));
    if (!title) return null;
    const places = Array.isArray(posting.jobLocation) ? posting.jobLocation : [posting.jobLocation];
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `${origin}/job/${id}`,
      company,
      location: places.map((p) => locationFromAddress(p?.address)).filter(Boolean).join('; '),
    };
    // The payload's own posting id; kept only when it agrees with the sitemap id.
    const payloadId = posting.identifier?.value;
    if (host && (typeof payloadId === 'string' || typeof payloadId === 'number') && String(payloadId) === id) {
      job.listingIdentity = { ats_provider: 'recman', board_slug: host, posting_id: id };
    }
    const postedAt = toEpochMs(posting.datePosted);
    if (postedAt !== undefined) job.postedAt = postedAt;
    Object.assign(job, employmentTypeField(posting.employmentType));
    const description = htmlToText(typeof posting.description === 'string' ? posting.description : '');
    if (description) job.description = description;
    return job;
  }
  return null;
}

/** @type {Provider} */
export default {
  id: 'recman',

  detect(entry) {
    const board = resolveOrigin(entry);
    return board ? { url: `${board.origin}/sitemap.xml` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveOrigin(entry);
    if (!board) throw new Error(`recman: no <tenant>.recman.io/.no/.page board in careers_url/api for ${entry?.name}`);
    const probing = Number(ctx?.maxPages) > 0;
    const callerPages = probing ? Math.max(1, Math.floor(Number(ctx.maxPages))) : Infinity;
    const pages = Math.min(resolveMaxPages(entry), callerPages);

    const xml = await fetchTextWithRetry(ctx, `${board.origin}/sitemap.xml`, { redirect: 'error' });
    const ids = parseSitemapIds(xml, board.host);
    const company = text(entry?.name);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    let failed = 0;
    let unreadable = 0; // 200 answers without a JobPosting payload (not the closed 404/410 pages)
    let read = 0;
    for (const id of ids.slice(0, pages)) {
      if (read > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      read++;
      let html;
      try {
        html = await fetchTextWithRetry(ctx, `${board.origin}/job/${id}`, { redirect: 'error' });
      } catch (err) {
        if (probing) throw err;
        if (err?.status !== 404 && err?.status !== 410) failed++;
        continue;
      }
      const job = parsePosting(html, board.origin, id, company, board.host);
      if (job) jobs.push(job); else unreadable++;
    }
    if (read > 0 && !jobs.length && failed + unreadable === read) {
      throw new Error(`recman: ${ids.length} postings listed in ${board.origin}/sitemap.xml, none readable (${failed} failed, ${unreadable} without a JobPosting payload)`);
    }
    const capped = !probing && ids.length > pages;
    if (capped) {
      console.warn(`recman: ${entry.name} lists ${ids.length} postings, read the newest ${pages}; raise max_pages on this entry`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length, total: ids.length });
    } else if (failed || unreadable) {
      markTruncated(jobs, 'fetch-error', { fetched: jobs.length, total: ids.length });
    }
    return jobs;
  },
};
