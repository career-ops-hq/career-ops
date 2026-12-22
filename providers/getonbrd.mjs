// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { paginate, reportWalks } from './_paginate.mjs';

// Get on Board provider — board-wide category feeds
// (https://www.getonbrd.com/api/v0/categories/{category}/jobs). Public,
// zero-auth JSON:API. `expand[]=company` embeds the company so its name is
// available at the list level; `expand[]=location_tenants` embeds the
// countries a `remote_local` posting is restricted to. The broad category feed is fetched (not the
// server-side ?query= search, which requires a query and narrows results) so
// scan.mjs's title_filter can gate on the configured titles instead. Each
// category feed is read to its proven end (providers/_paginate.mjs): a short or
// empty page, or a page of only already-seen postings. No page count ends it.
//
// Category defaults to `programming`. Override with `category: <slug>` or scan
// several in one entry with `categories: [<slug>, ...]` — the board splits
// leadership and ML/data roles out of `programming`, so an EM/Tech Lead search
// misses most of its matches without `operations-management` and
// `machine-learning-ai`. Jobs are deduped by URL across categories (a posting
// can be listed in more than one).
//
// Wire in via a `job_boards:` entry with `provider: getonbrd`.

const FEED_HOST = 'https://www.getonbrd.com';
const TRUSTED_HOST = 'www.getonbrd.com';
const DEFAULT_CATEGORY = 'programming';
// Category slugs are lowercase alphanumeric words joined by single hyphens.
// Anchored so a config typo can never inject a path segment or query into the
// feed URL (`../`, `?`, `//host`); the host assert below is the second gate.
const CATEGORY_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PER_PAGE = 100;
// Config validation, not a read bound: an entry listing more categories than
// this throws (never silently drops any), since each one is a full feed walk.
const MAX_CATEGORIES = 12;

/** Build the feed base URL for one category slug. */
function feedBase(category) {
  return `${FEED_HOST}/api/v0/categories/${category}/jobs`;
}

/**
 * Resolve the categories to scan, in config order, deduped.
 *
 * `categories:` (array) wins over `category:` (string); neither → the
 * `programming` default, which keeps pre-existing entries byte-identical.
 * Exported for tests.
 *
 * @param {any} entry
 * @returns {string[]}
 */
export function resolveCategories(entry) {
  const raw = entry?.categories !== undefined ? entry.categories : entry?.category;
  if (raw === undefined || raw === null) return [DEFAULT_CATEGORY];

  const list = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const c of list) {
    if (typeof c !== 'string' || !CATEGORY_SLUG_RE.test(c.trim())) {
      throw new Error(
        `getonbrd: invalid category ${JSON.stringify(c)} — expected a slug like "programming" or "machine-learning-ai"`,
      );
    }
    const slug = c.trim();
    if (!out.includes(slug)) out.push(slug);
  }
  if (!out.length) {
    throw new Error('getonbrd: `categories` is empty — omit it to use the "programming" default');
  }
  if (out.length > MAX_CATEGORIES) {
    throw new Error(
      `getonbrd: ${out.length} categories configured — cap is ${MAX_CATEGORIES} (each one is a full feed walk); split the entry`,
    );
  }
  return out;
}

/** @param {string} url */
function assertGetonbrdUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`getonbrd: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`getonbrd: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`getonbrd: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return url;
}

/**
 * Normalize a single Get on Board job (JSON:API resource). Exported for tests.
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `attributes.title`, trimmed (items without one are dropped).
 *   - url:      `links.public_url` — an absolute `https:` posting URL host-locked
 *               to www.getonbrd.com (off-host or non-https drops the item). It is
 *               the dedup key and is display-only (never server-fetched here).
 *   - company:  `attributes.company.data.attributes.name` (from `expand[]=company`),
 *               falling back to the portal entry name, then "Get on Board".
 *   - location: "Remote" when `attributes.remote` is true; a `remote_local`
 *               posting (remote for residents only) becomes
 *               "Remote (local: <countries>)" from `attributes.location_tenants`
 *               (sorted, deduped), or "Remote (local)" when none is embedded.
 *               Otherwise the joined
 *               `attributes.countries` (an array of country names in the live
 *               API; a plain string is tolerated for older payloads).
 *   - locations: those `remote_local` countries as an array (omitted when empty).
 *   - postedAt: `attributes.published_at` (epoch SECONDS) → epoch ms (omitted when absent).
 *
 * @param {any} j
 * @param {string} [fallbackCompany]
 * @returns {{ title: string, url: string, company: string, location: string, locations?: string[], postedAt?: number } | null}
 */
export function normalizeGetonbrdJob(j, fallbackCompany) {
  if (!j || typeof j !== 'object' || !j.attributes || typeof j.attributes !== 'object') return null;
  const attr = j.attributes;

  const title = typeof attr.title === 'string' ? attr.title.trim() : '';
  if (!title) return null;

  // url must be an absolute https posting link on www.getonbrd.com.
  let url = '';
  const rawUrl = j.links && typeof j.links.public_url === 'string' ? j.links.public_url.trim() : '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' && parsed.hostname === TRUSTED_HOST) url = parsed.href;
    } catch {
      // malformed URL → leave url = '' → dropped below
    }
  }
  if (!url) return null;

  const name = attr.company?.data?.attributes?.name;
  const company =
    typeof name === 'string' && name.trim() ? name.trim() : fallbackCompany || 'Get on Board';

  // `attributes.countries` is an array of country names in the live API (e.g.
  // ["Chile"]); older/edge payloads may send a plain string. Handle both.
  let location = '';
  /** @type {string[]} */
  let locations = [];
  if (attr.remote === true) {
    if (attr.remote_modality === 'remote_local') {
      const tenants = Array.isArray(attr.location_tenants?.data) ? attr.location_tenants.data : [];
      // Sorted so tenant order never changes the label: scan.mjs's location
      // dedup key does not split on commas.
      locations = [...new Set(tenants
        .map((t) => t?.attributes?.name)
        .filter((n) => typeof n === 'string' && n.trim())
        .map((n) => n.trim()))].sort();
      location = locations.length ? `Remote (local: ${locations.join(', ')})` : 'Remote (local)';
    } else {
      location = 'Remote';
    }
  } else if (Array.isArray(attr.countries)) {
    location = attr.countries
      .filter((c) => typeof c === 'string' && c.trim())
      .map((c) => c.trim())
      .join(', ');
  } else if (typeof attr.countries === 'string') {
    location = attr.countries.trim();
  }

  /** @type {{ title: string, url: string, company: string, location: string, locations?: string[], postedAt?: number }} */
  const job = { title, url, company, location };
  if (locations.length) job.locations = locations;
  // `attributes.published_at` is epoch SECONDS → convert to ms (omitted when absent).
  if (Number.isFinite(attr.published_at) && attr.published_at > 0) job.postedAt = attr.published_at * 1000;
  return job;
}

/** @type {Provider} */
export default {
  id: 'getonbrd',

  async fetch(entry, ctx) {
    const categories = resolveCategories(entry);
    const fallbackCompany = entry?.name;
    const out = [];
    // A posting can appear under several categories; first sighting wins so the
    // scanner never sees the same URL twice from one entry.
    const seen = new Set();
    const walks = [];

    for (const category of categories) {
      const base = assertGetonbrdUrl(feedBase(category));
      /** @param {number} page */
      const fetchPage = async (page) => {
        const url = `${base}?per_page=${PER_PAGE}&expand[]=company&expand[]=location_tenants&page=${page}`;
        // redirect:'error' prevents SSRF via server-side redirects
        const json = await ctx.fetchJson(url, { redirect: 'error' });
        if (!json || !Array.isArray(json.data)) {
          throw new Error(
            `getonbrd: unexpected API response for category "${category}" on page ${page} — expected { data: [...] }, got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`,
          );
        }
        const items = [];
        for (const j of json.data) {
          const normalized = normalizeGetonbrdJob(j, fallbackCompany);
          if (normalized) items.push(normalized);
        }
        // Progress counts every row the feed returned, kept or not. A short page is the last page.
        return { rows: json.data, items, next: json.data.length < PER_PAGE ? null : page + 1 };
      };
      const walk = await paginate(ctx, entry, { start: 1, fetchPage, idOf: (job) => job.url, rowId: (/** @type {any} */ j) => j?.id });
      walks.push(walk.truncated);
      for (const job of walk.items) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        out.push(job);
      }
    }
    return reportWalks(out, 'getonbrd', entry?.name, walks);
  },
};
