// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Talentsoft provider (Talentsoft / Cegid Talent Acquisition career sites,
// widely used in France). Single-company ATS adapter for `tracked_companies:`.
//
// Every tenant publishes its offer list as one RSS document at
// `https://<tenant>.talent-soft.com/handlers/offerRss.ashx`, so a scan is one
// request. The feed carries title (usually prefixed with the offer reference),
// link, publication date and the description (entity-escaped HTML); it has no
// location field. Auto-detects `<tenant>.talent-soft.com` URLs.
//
// ── `?top=` — the feed's default is NOT the whole board ──────────────────────
// Asked without parameters the handler answers with its own default page of
// **20 items**, whatever the tenant actually has open. `?top=<n>` raises that
// and is the only knob the handler takes: `skip`, `offset`, `start`, `from`,
// `page`, `nb`, `count` and `rows` are all ignored (every one of them measured
// live, 2026-12-14), so there is no second page to walk and one request with a
// large `top` is the complete read. The value saturates at the tenant's real
// inventory rather than erroring: a tenant with 236 offers answers 236 to
// `top=300`, `top=1000` and `top=5000` alike, and a tenant with 19 answers 19
// to `top=500`. DEFAULT_TOP is therefore set well above any observed board and
// only a tenant that fills it is reported as cut short.
//
// ── Branded hosts ────────────────────────────────────────────────────────────
// Tenants also run the same career site on their own domain, where nothing in
// the hostname names Talentsoft (`jobs.ca-cib.com`, measured 2026-12-14 —
// same `/handlers/offerRss.ashx`, same item shape). Such a host cannot be
// auto-claimed, so `detect()` stays locked to `<tenant>.talent-soft.com` and a
// branded host is reached only by an explicit `provider: talentsoft` on the
// entry. For that shape there is no vendor string to allowlist against — every
// tenant's domain is its own — and the SSRF protection is the central
// DNS/IP-layer guard wrapped around `ctx.fetchText`, the same arrangement
// `providers/phenom.mjs` documents. `redirect: 'error'` still applies.
//
// Learnt from the open-source `ever-jobs` project (MIT).

import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const HOST_RE = /^(?!www\.|api\.)[a-z0-9][a-z0-9-]*\.talent-soft\.com$/;
const FEED_PATH = '/handlers/offerRss.ashx';
// One request carries the whole board, so this is an item ceiling, not a page
// size. 2000 items of the observed ~4 KB each is ~8 MB, inside the 10 MB
// DEFAULT_MAX_BODY_BYTES in _http.mjs; the cap keeps a user override there too.
const DEFAULT_TOP = 1000;
const MAX_TOP_CAP = 2000;

/**
 * Resolve the tenant host from an entry. Only the hostname is trusted; the
 * origin is rebuilt by the caller and the input path is never inspected.
 *
 * `allowAnyHost` is for an entry that names this provider explicitly, where
 * the career site sits on the tenant's own branded domain and no vendor string
 * is left in the hostname to match. It never relaxes the protocol or
 * credential checks, and `detect()` never passes it — see the header.
 *
 * @param {any} entry
 * @param {{allowAnyHost?: boolean}} [options]
 * @returns {string | null}
 */
function resolveHost(entry, { allowAnyHost = false } = {}) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
    if (HOST_RE.test(host) || allowAnyHost) return host;
  }
  return null;
}

/**
 * The item ceiling for one feed read. `talentsoft: { top: N }` on the entry
 * raises or lowers it, bounded by MAX_TOP_CAP; anything else uses DEFAULT_TOP.
 * @param {any} entry
 * @returns {number}
 */
export function resolveTop(entry) {
  const v = entry?.talentsoft?.top;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_TOP_CAP);
  return DEFAULT_TOP;
}

/** @param {string} host @param {number} top @returns {string} */
export function feedUrl(host, top) {
  return `https://${host}${FEED_PATH}?top=${top}`;
}

/**
 * How many <item> elements the feed itself carried. The ceiling test has to
 * read this and not the parsed row count: parseTalentsoftFeed drops rows with
 * no usable link or title and de-dupes repeats, so a board that filled `top`
 * with one bad row among them would otherwise read as complete.
 * @param {string} xml
 * @returns {number}
 */
export function countFeedItems(xml) {
  return typeof xml === 'string' ? xml.split(/<item\b[^>]*>/i).length - 1 : 0;
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (!value || typeof value !== 'string') return undefined;
  // The feed writes "Mon, 26 Oct 2026 06:04:14 Z": a bare "Z" zone Date.parse may refuse.
  const parsed = Date.parse(value) || Date.parse(value.replace(/\s+Z$/i, ' GMT'));
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @param {string} block @param {string} tag */
function tagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  if (!m) return '';
  const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return (cdata ? cdata[1] : decodeEntities(m[1])).trim();
}

/**
 * Parse a Talentsoft offer RSS document. Exported for unit tests.
 * @param {string} xml
 * @param {string} host tenant host, used to keep only links on that host
 * @param {string} company
 */
export function parseTalentsoftFeed(xml, host, company) {
  if (typeof xml !== 'string' || !/<rss[\s>]/i.test(xml)) {
    throw new Error(`talentsoft: ${company} did not answer an RSS document`);
  }
  const out = [];
  const seen = new Set();
  for (const part of xml.split(/<item\b[^>]*>/i).slice(1)) {
    const item = part.split(/<\/item>/i)[0];
    let url = '';
    try {
      const link = new URL(tagText(item, 'link'));
      if (link.protocol === 'https:' && link.hostname.toLowerCase() === host) url = link.href;
    } catch { /* no usable link: drop the row */ }
    // "2026-800 - Sales Engineer": the reference is not part of the title.
    const title = tagText(item, 'title').replace(/^\s*\d{2,4}-[0-9A-Za-z]+\s*[-:–—]\s*/, '').trim();
    if (!title || !url || seen.has(url)) continue;
    seen.add(url);
    const description = htmlToText(tagText(item, 'description'));
    const postedAt = toEpochMs(tagText(item, 'pubDate'));
    out.push({
      title,
      url,
      company,
      location: '',
      ...(description ? { description } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
    });
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'talentsoft',

  // Host-locked on purpose: a branded tenant domain carries nothing that names
  // Talentsoft, so claiming one here would claim entries the user never
  // pointed at this provider. Those are reached by `provider: talentsoft`.
  detect(entry) {
    const host = resolveHost(entry);
    return host ? { url: feedUrl(host, DEFAULT_TOP) } : null;
  },

  async fetch(entry, ctx) {
    const explicit = entry?.provider === 'talentsoft';
    const host = resolveHost(entry, { allowAnyHost: explicit });
    if (!host) {
      throw new Error(
        explicit
          ? `talentsoft: ${entry?.name ?? 'entry'} needs an https careers_url or api on the tenant's career-site host`
          : `talentsoft: cannot derive a <tenant>.talent-soft.com host for ${entry?.name}`,
      );
    }
    const top = resolveTop(entry);
    const xml = await fetchTextWithRetry(ctx, feedUrl(host, top), {
      redirect: 'error',
      headers: { accept: 'application/rss+xml, application/xml, */*' },
    });
    const jobs = parseTalentsoftFeed(xml, host, entry.name);
    // The handler saturates at the real inventory, so a short answer is the
    // whole board. Only a feed that filled `top` exactly may have had more.
    if (countFeedItems(xml) >= top) {
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
      console.error(
        `⚠️  talentsoft: ${entry?.name ?? host} filled the ${top}-item feed ceiling — raise talentsoft.top on this entry for more`,
      );
    }
    return jobs;
  },
};
