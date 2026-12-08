// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchJsonWithRetry, fetchTextWithRetry } from './_http.mjs';

// Talentech career-site provider — a single-company ATS adapter for
// `tracked_companies:`. Every customer has a career site at
// `https://jobs.talentech.com/<slug>`. The page embeds the address of its
// public job feed,
//   https://careersites-api.talentech.io/feed/<tenant-uuid>?domain_id=<uuid>
// a JSON array with one object per open job (title, location, category,
// application deadline and the posting page `job_ad`). No login, cookie or
// token is needed. fetch() reads the board page once to find that address, then
// the feed: two requests, no pagination, no per-posting requests.
//
// Config: `careers_url: https://jobs.talentech.com/<slug>` (any path under it,
// including a posting link), or `api:` set to the feed address when it is
// already known (then the board page is not read). The customer's own branded
// careers domain is never claimed; it can only be reached through `api:`.
//
// Failure answers: a board page without the feed address (an unknown slug, or a
// changed page) throws, so it never reads as an empty board. A feed that is a
// JSON array, empty or not, is the documented container; anything else throws.
//
// Notes: the feed's `apply_url` is usually a form on another Talentech host
// (ReachMee); `job.url` is the posting page `job_ad` on jobs.talentech.com,
// which is the one page the listing itself serves. The feed carries no publish
// date and no description, so neither is set.

const BOARD_HOST = 'jobs.talentech.com';
const FEED_HOST = 'careersites-api.talentech.io';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const FEED_RE = new RegExp(`^/feed/(${UUID})/?$`, 'i');
const FEED_IN_PAGE_RE = new RegExp(`careersites-api\\.talentech\\.io/feed/(${UUID})(?:\\?(?:[^"'<>\\s#]*&(?:amp;)?)?domain_id=(${UUID}))?`, 'i');
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/;
// First path segments on jobs.talentech.com that are not customer boards.
const RESERVED = new Set(['api', 'assets', 'static', 'login', 'job', 'jobs', 'robots.txt', 'favicon.ico']);

/** @param {unknown} v */
function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * @param {unknown} raw
 * @returns {URL | null} an https URL without credentials or a port, else null
 */
function plainHttps(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  return u;
}

/**
 * The board slug of a `jobs.talentech.com/<slug>[/...]` link, or null.
 * @param {unknown} raw
 */
export function boardSlugFromUrl(raw) {
  const u = plainHttps(raw);
  if (!u || u.hostname.replace(/\.$/, '').toLowerCase() !== BOARD_HOST) return null;
  const seg = u.pathname.split('/')[1] ?? '';
  let slug = seg;
  try {
    slug = decodeURIComponent(seg);
  } catch { /* keep the raw segment; the slug test below rejects it */ }
  return SLUG_RE.test(slug) && !RESERVED.has(slug.toLowerCase()) ? slug : null;
}

/**
 * The feed a `careersites-api.talentech.io/feed/<uuid>[?domain_id=<uuid>]` link names, or null.
 * @param {unknown} raw
 * @returns {{ tenant: string, domain: string } | null}
 */
export function feedFromUrl(raw) {
  const u = plainHttps(raw);
  if (!u || u.hostname.replace(/\.$/, '').toLowerCase() !== FEED_HOST) return null;
  const m = u.pathname.match(FEED_RE);
  if (!m) return null;
  const domain = u.searchParams.get('domain_id') ?? '';
  if (domain && !new RegExp(`^${UUID}$`, 'i').test(domain)) return null;
  return { tenant: m[1].toLowerCase(), domain: domain.toLowerCase() };
}

/** @param {{ tenant: string, domain: string }} f */
function feedUrl(f) {
  return `https://${FEED_HOST}/feed/${f.tenant}${f.domain ? `?domain_id=${f.domain}` : ''}`;
}

/**
 * The feed address a board page embeds, or null.
 * @param {string} html
 * @returns {{ tenant: string, domain: string } | null}
 */
export function feedFromPage(html) {
  const m = typeof html === 'string' ? html.match(FEED_IN_PAGE_RE) : null;
  return m ? { tenant: m[1].toLowerCase(), domain: (m[2] ?? '').toLowerCase() } : null;
}

/**
 * The posting page, accepted only as https on jobs.talentech.com.
 * @param {unknown} raw
 */
function postingUrl(raw) {
  const u = plainHttps(raw);
  return u && u.hostname.toLowerCase() === BOARD_HOST ? u.href : null;
}

/**
 * Map one feed object to a Job, or null when it lacks a title or a usable URL.
 * @param {any} item
 * @param {string} companyName
 * @param {string} tenant
 */
export function parseTalentechItem(item, companyName, tenant) {
  if (!item || typeof item !== 'object') return null;
  const title = str(item.title);
  const url = postingUrl(item.job_ad);
  if (!title || !url) return null;
  /** @type {import('./_types.js').Job} */
  const job = { title, url, company: companyName, location: str(item.location) };
  const department = str(item.department) || str(item.category);
  if (department) job.department = department;
  const id = typeof item.job_id === 'string' ? item.job_id : '';
  if (id && id === id.trim() && /^[\w-]{1,64}$/.test(id)) {
    job.listingIdentity = { ats_provider: 'talentech', board_slug: tenant, posting_id: id };
  }
  return job;
}

/**
 * Read a feed. Throws unless it is a JSON array.
 * @param {any} json
 * @param {string} companyName
 * @param {string} tenant
 */
export function parseTalentechFeed(json, companyName, tenant) {
  if (!Array.isArray(json)) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`talentech: unexpected feed for ${tenant} — expected an array, got: [${got}]`);
  }
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  for (const item of json) {
    const job = parseTalentechItem(item, companyName, tenant);
    if (!job || seen.has(job.url)) continue;
    seen.add(job.url);
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'talentech',

  detect(entry) {
    const feed = feedFromUrl(entry?.api);
    if (feed) return { url: feedUrl(feed) };
    const slug = boardSlugFromUrl(entry?.api) ?? boardSlugFromUrl(entry?.careers_url);
    return slug ? { url: `https://${BOARD_HOST}/${encodeURIComponent(slug)}` } : null;
  },

  async fetch(entry, ctx) {
    let feed = feedFromUrl(entry?.api);
    if (!feed) {
      const slug = boardSlugFromUrl(entry?.api) ?? boardSlugFromUrl(entry?.careers_url);
      if (!slug) {
        throw new Error(`talentech: no jobs.talentech.com/<slug> board or careersites-api feed in careers_url/api for ${entry?.name}`);
      }
      const html = await fetchTextWithRetry(ctx, `https://${BOARD_HOST}/${encodeURIComponent(slug)}`, { redirect: 'error' });
      feed = feedFromPage(html);
      if (!feed) {
        throw new Error(`talentech: no careersites-api feed address on the ${slug} board page (unknown board, or the page changed)`);
      }
    }
    const json = await fetchJsonWithRetry(ctx, feedUrl(feed), { redirect: 'error' });
    return parseTalentechFeed(json, entry.name, feed.tenant);
  },
};
