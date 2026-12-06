// @ts-check
import { decodeEntities } from './_html-entities.mjs';
/** @typedef {import('./_types.js').Provider} Provider */

// LaraJobs provider — the board-wide public RSS feed at
// https://larajobs.com/rss (Laravel / PHP jobs). The feed is public, no-auth,
// and XML, so it is parsed in-process with the same tiny tag extractor as
// providers/nodesk.mjs rather than adding an XML dependency.
//
// The feed moved from /feed (now 404) to /rss with a new shape (#8307): items
// carry only <title>, <link>, <guid>, <pubDate> and <description>, with no
// `job:` namespace. The company is the tail of the title after the last
// " — " ("Medior / Senior PHP Developer (Laravel) — Ping Media B.V."), and
// there is no location in the feed at all — <description> is a fixed
// source/availability sentence, so location stays empty. The feed pages
// (50 items, atom:link rel="next"); like the old feed only the first page is
// read, newest first — scan history dedupes the overlap between runs.
//
// Wire in via a `job_boards:` entry with `provider: larajobs`.

const FEED_URL = 'https://larajobs.com/rss';
const TRUSTED_HOST = 'larajobs.com';

/** @param {string} url */
function assertLarajobsUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`larajobs: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`larajobs: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`larajobs: untrusted hostname "${parsed.hostname}" - must be ${TRUSTED_HOST}`);
  }
  return url;
}

// NaN-safe Date.parse - `|| undefined` would also coerce a valid epoch 0.
function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function fallbackCompany(entry) {
  return typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : 'LaraJobs';
}

/** @type {Provider} */
export default {
  id: 'larajobs',

  detect(entry) {
    return entry?.provider === 'larajobs' ? { url: FEED_URL } : null;
  },

  async fetch(entry, ctx) {
    const feedUrl = assertLarajobsUrl(FEED_URL);
    // redirect:'error' prevents SSRF via server-side redirects; combined with
    // assertLarajobsUrl above it keeps the request pinned to larajobs.com.
    const text = await ctx.fetchText(feedUrl, { redirect: 'error' });
    return parseLarajobsFeed(text, fallbackCompany(entry));
  },
};

// Resolve a tag's inner text: unwrap a CDATA section, else decode entities.
function extractText(inner) {
  const cdata = inner.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return cdata[1].trim();
  return decodeEntities(inner).trim();
}

// Extract the text of the first <tag>...</tag> in a block. Returns '' when
// absent. Tag names may carry a namespace colon (e.g. job:company).
function tagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? extractText(m[1]) : '';
}

// Keep only absolute HTTPS links hosted on the trusted board domain.
function cleanUrl(value) {
  if (!value) return '';
  try {
    const parsed = new URL(value.trim());
    const host = parsed.hostname.toLowerCase();
    const trusted = host === TRUSTED_HOST || host.endsWith(`.${TRUSTED_HOST}`);
    return parsed.protocol === 'https:' && trusted ? parsed.href : '';
  } catch {
    return '';
  }
}

/**
 * Parse LaraJobs' public RSS jobs feed. Exported for unit tests.
 *
 * Shape: `<rss><channel><item>...</item>...</channel></rss>`. Each item exposes
 * `<title>`, `<link>`, `<pubDate>` and a fixed-source `<description>`; there
 * is no `job:` namespace and no location in the feed. The title is
 * "Role — Company" (spaced em dash, company last), so the company is the
 * text after the LAST " — " — a role can itself carry dashes
 * ("122026 - Bolsista - Isi ... — FIERGS"). An item that does carry a
 * `<job:company>` keeps its whole title and that company. A title without
 * the separator falls back to `<dc:creator>` then the entry name for the
 * company, as before.
 *
 * @param {string} xml - raw RSS feed body
 * @param {string} [defaultCompany] - fallback company when the feed omits one
 * @returns {Array<{title: string, url: string, company: string, location: string, postedAt?: number}>}
 */
export function parseLarajobsFeed(xml, defaultCompany = 'LaraJobs') {
  if (typeof xml !== 'string') return [];
  const fallback = typeof defaultCompany === 'string' && defaultCompany.trim() ? defaultCompany.trim() : 'LaraJobs';
  const jobs = [];
  const blocks = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];

  for (const item of blocks) {
    const url = cleanUrl(tagText(item, 'link'));
    if (!url) continue;

    const rawTitle = tagText(item, 'title');
    if (!rawTitle) continue;

    // An explicit `job:company` wins and the title stays whole: a title such as
    // "Laravel Engineer — Payments" carries a team, not the employer. Only when
    // the namespace company is absent is "Role — Company" split, on the LAST
    // spaced em dash so a dashed role keeps its dashes.
    const nsCompany = tagText(item, 'job:company');
    const sep = nsCompany ? -1 : rawTitle.lastIndexOf(' — ');
    const title = sep === -1 ? rawTitle : rawTitle.slice(0, sep).trim();
    const company = nsCompany
      || (sep === -1 ? '' : rawTitle.slice(sep + 3).trim())
      || tagText(item, 'dc:creator')
      || fallback;
    if (!title) continue;
    const postedAt = toEpochMs(tagText(item, 'pubDate'));
    const job = {
      title,
      company,
      location: tagText(item, 'job:location'),
      url,
    };
    if (postedAt !== undefined) job.postedAt = postedAt;
    jobs.push(job);
  }

  return jobs;
}
