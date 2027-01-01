// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Talentsoft provider (Talentsoft / Cegid Talent Acquisition career sites,
// widely used in France). Single-company ATS adapter for `tracked_companies:`.
//
// Every tenant publishes its whole offer list as one RSS document at
// `https://<tenant>.talent-soft.com/handlers/offerRss.ashx`, so a scan is one
// request. The feed carries title (usually prefixed with the offer reference),
// link, publication date and the description (entity-escaped HTML); it has no
// location field. Auto-detects `<tenant>.talent-soft.com` URLs.
//
// Learnt from the open-source `ever-jobs` project (MIT).

import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchTextWithRetry } from './_http.mjs';

const HOST_RE = /^(?!www\.|api\.)[a-z0-9][a-z0-9-]*\.talent-soft\.com$/;
const FEED_PATH = '/handlers/offerRss.ashx';

/**
 * Resolve the tenant host from an entry. Only the hostname is trusted; the
 * origin is rebuilt by the caller and the input path is never inspected.
 * @param {any} entry
 * @returns {string | null}
 */
function resolveHost(entry) {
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
    if (HOST_RE.test(host)) return host;
  }
  return null;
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

  detect(entry) {
    const host = resolveHost(entry);
    return host ? { url: `https://${host}${FEED_PATH}` } : null;
  },

  async fetch(entry, ctx) {
    const host = resolveHost(entry);
    if (!host) throw new Error(`talentsoft: cannot derive a <tenant>.talent-soft.com host for ${entry?.name}`);
    const xml = await fetchTextWithRetry(ctx, `https://${host}${FEED_PATH}`, {
      redirect: 'error',
      headers: { accept: 'application/rss+xml, application/xml, */*' },
    });
    return parseTalentsoftFeed(xml, host, entry.name);
  },
};
