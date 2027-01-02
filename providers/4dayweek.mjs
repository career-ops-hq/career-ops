// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { resolvePageBound } from './_page-bound.mjs';
import { normalizeWorkplaceType, workplaceField } from './_workplace-type.mjs';

// 4 Day Week provider — board-wide aggregator of 4-day-week / reduced-hours
// roles. Public, zero-auth JSON API: https://4dayweek.io/api/v2/jobs
// Response shape: { data: [ { id, title, slug, url, company: { name, slug,
//   ... }, work_arrangement, locations: [{ city, country, ... }],
//   posted_at (ISO 8601), ... } ], total, page, limit, has_more }
//
// This is the endpoint robots.txt allows (`Allow: /api/v2`, with `Disallow:
// /api/` for everything else). The older /api/jobs feed sits under that
// Disallow and now serves its newest rows locked: empty slug and company, so a
// scan silently lost the freshest postings.
//
// The canonical posting page is https://4dayweek.io/job/<slug> (the rel=canonical
// page; the /jobs and /remote-jobs paths soft-404 to the listing). The URL is
// built from the slug, the only variable part, constrained to a safe token.
//
// Paginated 25/page via ?page=N; bounded by max_pages (default 3, cap 50) and
// the has_more flag. Expired postings (is_expired) are dropped.
//
// Wire in via a `job_boards:` entry with `provider: 4dayweek`.

const FEED_BASE = 'https://4dayweek.io/api/v2/jobs';
const TRUSTED_HOST = '4dayweek.io';
const JOB_BASE = `https://${TRUSTED_HOST}/job`;
const PER_PAGE = 25;
const DEFAULT_MAX_PAGES = 3;
const MAX_PAGES_CAP = 50;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

function detectFourDayEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.provider === '4dayweek') return { url: FEED_BASE };
  if (entry.provider) return null;

  for (const value of [entry.api, entry.careers_url]) {
    if (typeof value !== 'string') continue;
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'https:' && parsed.hostname === TRUSTED_HOST) {
        return { url: FEED_BASE };
      }
    } catch {
      // Ignore malformed URLs; another provider may still claim the entry.
    }
  }
  return null;
}

/** @param {string} url */
function assertFourDayUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`4dayweek: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`4dayweek: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`4dayweek: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return url;
}

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped. */
function resolveMaxPages(entry, ctx) {
  return resolvePageBound(entry, ctx, { defaultMax: DEFAULT_MAX_PAGES, cap: MAX_PAGES_CAP });
}

// NaN-safe: `posted_at` is an ISO string, a legacy `posted` is epoch SECONDS;
// anything that does not parse yields undefined.
function toEpochMs(j) {
  if (typeof j.posted_at === 'string') {
    const ms = Date.parse(j.posted_at);
    if (!Number.isNaN(ms)) return ms;
  }
  return Number.isFinite(j.posted) ? j.posted * 1000 : undefined;
}

/**
 * Normalize a single 4 Day Week job. Exported for unit tests.
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `title`, trimmed (postings without one are dropped).
 *   - url:      built as `https://4dayweek.io/job/<slug>`. The slug must match
 *               a safe token (no slashes/spaces) or the posting is dropped; the
 *               URL is the dedup key and display-only.
 *   - company:  `company.name` (else `company_name`), falling back to the portal
 *               entry name, then "4 Day Week".
 *   - location: first `locations[]` as "city, country"; "Remote" is appended when
 *               the job's (or location's) work_arrangement is "remote".
 *   - postedAt: `posted_at` (ISO 8601) → epoch ms; a legacy `posted` (epoch
 *               SECONDS) is still read. Omitted when neither parses.
 *
 * Expired postings (`is_expired === true`) are dropped.
 *
 * @param {any} j
 * @param {string} [fallbackCompany]
 * @returns {{ title: string, url: string, company: string, location: string, workplaceType?: 'remote' | 'hybrid' | 'onsite', postedAt?: number } | null}
 */
export function normalize4dwJob(j, fallbackCompany) {
  if (!j || typeof j !== 'object') return null;
  if (j.is_expired === true) return null;

  const title = typeof j.title === 'string' ? j.title.trim() : '';
  if (!title) return null;

  const slug = typeof j.slug === 'string' ? j.slug.trim() : '';
  if (!SLUG_RE.test(slug)) return null; // need a clean slug to build the url
  const url = `${JOB_BASE}/${encodeURIComponent(slug)}`;

  const company =
    j.company && typeof j.company === 'object' && typeof j.company.name === 'string' && j.company.name.trim()
      ? j.company.name.trim()
      : typeof j.company_name === 'string' && j.company_name.trim()
        ? j.company_name.trim()
        : typeof fallbackCompany === 'string' && fallbackCompany.trim()
          ? fallbackCompany.trim()
          : '4 Day Week';

  const first = Array.isArray(j.locations) && j.locations[0] && typeof j.locations[0] === 'object' ? j.locations[0] : {};
  const city = typeof first.city === 'string' ? first.city.trim() : '';
  const country = typeof first.country === 'string' ? first.country.trim() : '';
  const base = [city, country].filter(Boolean).join(', ');
  const remote = j.work_arrangement === 'remote' || first.work_arrangement === 'remote';
  const location = [base, remote ? 'Remote' : ''].filter(Boolean).join(', ');
  // work_arrangement enum: onsite / hybrid / remote; fall back to the first
  // location's copy when the job omits it.
  const arrangement = normalizeWorkplaceType(j.work_arrangement) ?? normalizeWorkplaceType(first.work_arrangement);

  /** @type {{ title: string, url: string, company: string, location: string, workplaceType?: 'remote' | 'hybrid' | 'onsite', postedAt?: number }} */
  const job = { title, url, company, location, ...workplaceField(arrangement) };
  const postedAt = toEpochMs(j);
  if (postedAt !== undefined) job.postedAt = postedAt;
  return job;
}

/** @type {Provider} */
export default {
  id: '4dayweek',

  detect: detectFourDayEntry,

  async fetch(entry, ctx) {
    assertFourDayUrl(FEED_BASE);
    const maxPages = resolveMaxPages(entry, ctx);
    const fallbackCompany = entry?.name;
    const out = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = `${FEED_BASE}?page=${page}`;
      // redirect:'error' prevents SSRF via server-side redirects
      const json = await ctx.fetchJson(url, { redirect: 'error' });
      if (!json || !Array.isArray(json.data)) {
        throw new Error(
          `4dayweek: unexpected API response on page ${page} — expected { data: [...] }, got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`,
        );
      }
      for (const j of json.data) {
        const normalized = normalize4dwJob(j, fallbackCompany);
        if (normalized) out.push(normalized);
      }
      if (json.has_more === false) break; // last page per the API flag
      if (json.data.length < PER_PAGE) break; // short page → last page
    }
    return out;
  },
};
