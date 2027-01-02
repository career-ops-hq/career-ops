// @ts-check
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { normalizeEmploymentType } from './_employment-type.mjs';
import { isAssignedCountryCode } from './_country.mjs';
/** @typedef {import('./_types.js').Provider} Provider */

// We Work Remotely provider - board-wide RSS feed
// (https://weworkremotely.com/remote-jobs.rss). The feed is public, no-auth,
// and XML, so it is parsed in-process with the same tiny tag extractor approach
// as providers/personio.mjs rather than adding an XML dependency.
//
// Wire in via a `job_boards:` entry with `provider: weworkremotely`.

const FEED_URL = 'https://weworkremotely.com/remote-jobs.rss';
const TRUSTED_HOST = 'weworkremotely.com';

/** @param {string} url */
function assertWwrUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`weworkremotely: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`weworkremotely: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`weworkremotely: untrusted hostname "${parsed.hostname}" - must be ${TRUSTED_HOST}`);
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
  return typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : 'We Work Remotely';
}

/** @type {Provider} */
export default {
  id: 'weworkremotely',

  detect(entry) {
    return entry?.provider === 'weworkremotely' ? { url: FEED_URL } : null;
  },

  async fetch(entry, ctx) {
    const feedUrl = assertWwrUrl(FEED_URL);
    // redirect:'error' prevents SSRF via server-side redirects; combined with
    // assertWwrUrl above it keeps the request pinned to weworkremotely.com.
    const text = await ctx.fetchText(feedUrl, { redirect: 'error' });
    return parseWwrFeed(text, fallbackCompany(entry));
  },
};

// Resolve a tag's inner text: unwrap a CDATA section, else decode entities.
function extractText(inner) {
  const cdata = inner.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return cdata[1].trim();
  return decodeEntities(inner).trim();
}

// Extract the text of the first <tag>...</tag> in a block. Returns '' when absent.
function tagText(block, tag) {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? extractText(m[1]) : '';
}

/**
 * The ISO 3166-1 alpha-2 code behind the flag emoji in `<country>`
 * ("🇺🇸 United States of America" → "US"). A flag is two regional-indicator
 * letters; a subdivision flag (England, Scotland, Wales) is a black flag plus
 * tag letters, whose first two give the country ("gbeng" → "GB"). A code
 * counts only when it is an assigned country code, so "🇽🇽" and "🇪🇺" give none. Repeated flags
 * of one country give that country. A posting open to flags for more than one
 * country ("🇨🇦 Canada, 🇵🇱 Poland, and 🇬🇧 United Kingdom ...") gets none, as
 * one code would misstate it, and so does a value with no flag.
 * @param {string} value
 * @returns {string | undefined}
 */
function countryCodeFromFlags(value) {
  const letter = (c) => String.fromCharCode(c.codePointAt(0) - 0x1F1E6 + 65);
  const codes = new Set([
    ...[...value.matchAll(/([\u{1F1E6}-\u{1F1FF}])([\u{1F1E6}-\u{1F1FF}])/gu)]
      .map((m) => letter(m[1]) + letter(m[2])),
    ...[...value.matchAll(/\u{1F3F4}([\u{E0061}-\u{E007A}]{2})[\u{E0061}-\u{E007A}]*\u{E007F}/gu)]
      .map((m) => [...m[1]].map((c) => String.fromCharCode(c.codePointAt(0) - 0xE0061 + 65)).join('')),
  ]);
  if (codes.size !== 1) return undefined;
  const [code] = codes;
  return isAssignedCountryCode(code) ? code : undefined;
}

/**
 * The places in `<country>`, one per flag, as written after it
 * ("🇺🇸 United States, 🇪🇺 Europe" → ["United States", "Europe"]). The joining
 * comma and "and" are dropped; a repeated place is kept once. A value with no
 * flag is one place ("Germany"). Empty gives none.
 * @param {string} value
 * @returns {string[]}
 */
function placesFromFlags(value) {
  const flag = /[\u{1F1E6}-\u{1F1FF}]{2}|\u{1F3F4}[\u{E0061}-\u{E007A}]+\u{E007F}/u;
  const parts = value.split(new RegExp(flag.source, 'gu')).slice(flag.test(value) ? 1 : 0);
  const places = parts
    .map((p) => p.trim().replace(/^(?:,\s*)?(?:and\s+)?/, '').replace(/(?:\s*,)?(?:\s+and)?\s*$/, '').trim())
    .filter(Boolean);
  return [...new Set(places)];
}

function cleanUrl(value) {
  if (!value) return '';
  const trimmed = value.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const trusted = host === TRUSTED_HOST || host.endsWith(`.${TRUSTED_HOST}`);
    return parsed.protocol === 'https:' && trusted ? parsed.href : '';
  } catch {
    return '';
  }
}

function splitTitle(rawTitle, defaultCompany) {
  const text = rawTitle.trim();
  const colon = text.indexOf(':');
  if (colon > 0) {
    const company = text.slice(0, colon).trim();
    const title = text.slice(colon + 1).trim();
    if (company && title) return { company, title };
  }
  return { company: defaultCompany, title: text };
}

/**
 * Parse We Work Remotely's public RSS jobs feed. Exported for unit tests.
 *
 * Shape: `<rss><channel><item>...</item>...</channel></rss>`, each item
 * carrying `<title>`, `<link>`, `<pubDate>`, and often `<region>`,
 * `<category>` and `<type>` (the employment type, normalized into
 * `employmentType`), `<country>` (its flag gives `country`), and
 * `<description>` holds the posting's HTML. The title is usually
 * "Company: Role"; when that split is present, company and title are
 * normalized separately. The RSS `<link>` is the dedup key; items without a
 * usable absolute URL are dropped.
 *
 * @param {string} xml - raw RSS feed body
 * @param {string} [defaultCompany] - fallback company for unsplittable titles
 * @returns {Array<{title: string, url: string, company: string, location: string, isRemote: true, workplaceType: 'remote', description?: string, postedAt?: number, employmentType?: string, country?: string, locations?: string[]}>}
 */
export function parseWwrFeed(xml, defaultCompany = 'We Work Remotely') {
  if (typeof xml !== 'string') return [];
  const fallback = typeof defaultCompany === 'string' && defaultCompany.trim() ? defaultCompany.trim() : 'We Work Remotely';
  const jobs = [];
  const blocks = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];

  for (const item of blocks) {
    const url = cleanUrl(tagText(item, 'link'));
    if (!url) continue;

    const rawTitle = tagText(item, 'title');
    if (!rawTitle) continue;

    const { company, title } = splitTitle(rawTitle, fallback);
    const location = tagText(item, 'region') || tagText(item, 'category');

    const job = {
      title,
      company,
      location,
      url,
      // Every posting on this board is remote, and its location field is an
      // eligibility label ("Worldwide", "Europe", "USA") with no Remote word.
      // Without isRemote, workplace_policy reads it as an office location,
      // and without workplaceType a workplace_filter with include_unknown:false
      // drops every row as unknown.
      isRemote: true,
      workplaceType: 'remote',
      postedAt: toEpochMs(tagText(item, 'pubDate')),
    };
    // The posting's HTML is in this same feed, so it costs no request.
    // content_filter, country_eligibility_filter and visa_filter read it, and
    // formatScanHistoryRow() fingerprints it. Omitted when the text is empty,
    // the "no signal" path each of those filters handles.
    const description = htmlToText(tagText(item, 'description'));
    if (description) job.description = description;
    // <type> is the posting's employment type ("Full-Time", "Contract").
    const employmentType = normalizeEmploymentType(tagText(item, 'type'));
    if (employmentType) job.employmentType = employmentType;
    // <country> is the posting's country, with its flag first. Empty on most items.
    const countryText = tagText(item, 'country');
    const country = countryCodeFromFlags(countryText);
    if (country) job.country = country;
    const places = placesFromFlags(countryText);
    if (places.length > 0) job.locations = places;
    jobs.push(job);
  }

  return jobs;
}
