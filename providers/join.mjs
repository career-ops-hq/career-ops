// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchJsonWithRetry, fetchTextWithRetry } from './_http.mjs';
import { cachedLookup } from './_cached-lookup.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// join.com provider — single-company ATS adapter for `tracked_companies:`.
// Auto-detects from careers_url matching join.com/companies/<slug>.
// No API key needed. Two steps:
//   1. The careers page (https://join.com/companies/<slug>) embeds the company
//      record as JSON; only `company.id` is read from it. The current frontend
//      keeps it in <script id="island-page-data">, under `pageData`. Cloudflare
//      can still serve pages of the older frontends from cache for days: those
//      have a Next.js __NEXT_DATA__ blob with the record under
//      `props.pageProps.pageData` or, older still, `initialState`.
//   2. The job list comes from the public GraphQL endpoint the careers page
//      itself calls when the visitor pages through the list
//      (POST https://join.com/candidate-api/graphql, query `publicJobs`). The
//      job list embedded in the HTML is not used: Cloudflare serves the page
//      from a cache that can be days old, `?page=N` can return a cached copy of
//      another page, and each page holds only 5 jobs.
//
// The company id is assumed not to change, so step 1 is skipped where the id
// is already known: `entry.company_id` when a directory supplies it, else
// `ctx.idCache` (see provider-id-cache.mjs) from an earlier scan. A cached id
// is checked against the careers page again once it is older than
// DEFAULT_RECHECK_MS (_cached-lookup.mjs), which is also how a deleted company
// — one whose old id still answers with an empty job list — surfaces as a dead
// board, and how a changed id would be picked up.
//
// `parseCompanySitemap` reads join.com's own company directory,
// https://join.com/companies/sitemap.xml, for scan-ats-full.mjs.

const GRAPHQL_URL = 'https://join.com/candidate-api/graphql';

// The server caps pageSize at 100: a larger value still returns 100 items and
// a pageInfo.pageCount computed for 100.
const PAGE_SIZE = 100;

const PUBLIC_JOBS_QUERY = `query PublicJobsList($input: PublicJobsQueryInput!) {
  publicJobs(input: $input) {
    items {
      id
      title
      createdAt
      descriptionHtml
      language {
        iso6391
      }
      workplaceType
      remoteType
      remoteRegion {
        name
      }
      city {
        cityName
        countryName
      }
      country {
        name
      }
    }
    pageInfo {
      pageCount
    }
  }
}`;

// Pagination ends only on proof the board is done (providers/_paginate.mjs):
// an empty page, a page of jobs already seen, or a short page (fewer than
// PAGE_SIZE rows) that pageInfo.pageCount agrees is the last. pageCount alone
// never ends the walk (a reported count can be stale or clamped), and a short
// page alone does not either (a server that clamps pageSize would cut every
// board after one page). An entry `max_pages` is an explicit, reported sample;
// ctx.maxPages (verify-portals' liveness probe) a silent bound. The helper's
// safety ceiling bounds a source that never ends, and reports it.

// The GraphQL endpoint rate-limits across all tenants: about 100 requests in a
// burst, then every request is refused for a few seconds, and a sustained
// sweep is held to roughly ten boards a second. The refusal is an HTTP 200
// whose body carries a GraphQL error with `extensions.code` TOO_MANY_REQUESTS,
// so `rateLimitAware` below turns it into a 429 for the shared retry. The
// backoff (2 s, 4 s, 8 s, 16 s, 16 s) outlasts the refusal window even when
// several boards are waiting on it at once.
const RETRY_POLICY = { retries: 5, baseDelayMs: 2_000, maxDelayMs: 16_000 };
// Spacing between the pages of one board. Few boards have more than one page
// of PAGE_SIZE jobs; the delay keeps the walk of a big one from adding a burst
// on top of the cross-tenant limit above.
const INTER_PAGE_DELAY_MS = 250;
const RATE_LIMIT_CODE = 'TOO_MANY_REQUESTS';
// Fallback for a refusal that arrives without the code.
const RATE_LIMIT_RE = /too many requests/i;

// How the careers page labels a posting's place, from workplaceType and
// remoteType: an on-site or hybrid posting shows its city and country, a
// remote one only the area it is open to. The city of a remote posting is the
// company's default city, not a requirement, so it is left out.
/**
 * @param {any} j - A publicJobs item.
 * @returns {string}
 */
export function formatLocation(j) {
  const city = typeof j?.city?.cityName === 'string' ? j.city.cityName.trim() : '';
  const country = [j?.country?.name, j?.city?.countryName].find(v => typeof v === 'string' && v.trim())?.trim() || '';
  if (j?.workplaceType === 'REMOTE') {
    const region = typeof j.remoteRegion?.name === 'string' ? j.remoteRegion.name.trim() : '';
    const area = j.remoteType === 'ANYWHERE' ? 'worldwide' : j.remoteType === 'REGION' ? region : country;
    return area ? `Remote (${area})` : 'Remote';
  }
  const place = [city, country].filter(Boolean).join(', ');
  if (j?.workplaceType === 'HYBRID') return place ? `${place} (hybrid)` : 'Hybrid';
  return place;
}

// NaN-safe ISO → epoch ms; an absent or unparseable date leaves postedAt unset
// so the age filters treat the posting as undated instead of as epoch zero.
function toEpochMs(value) {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * The posting's ATS-native identity: the company slug the board was fetched
 * at and the job's numeric `id` from the payload, never parsed out of a URL.
 * The slug is the company's own spelling (join.com answers the careers page
 * only at it; any other spelling is a redirect, which fetch refuses). The id
 * is join.com's integer job id, the identifier that stays the same for the
 * posting's whole life, rendered in its one decimal form, as greenhouse.mjs
 * does for its numeric ids. Returns undefined for anything else (a non-integer,
 * unsafe or non-positive id, or a slug that is empty, padded or carries control
 * characters), so that row falls back to URL dedup.
 * Exported for unit tests.
 *
 * @param {string | null | undefined} slug
 * @param {unknown} id
 * @returns {{ats_provider: 'join', board_slug: string, posting_id: string} | undefined}
 */
export function joinListingIdentity(slug, id) {
  if (typeof slug !== 'string' || slug === '' || slug !== slug.trim() || /[\u0000-\u001f\u007f]/u.test(slug)) return undefined;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return undefined;
  return { ats_provider: 'join', board_slug: slug, posting_id: String(id) };
}

export function extractSlug(url) {
  let parsed;
  try { parsed = new URL(url || ''); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'join.com') return null;
  const match = parsed.pathname.match(/^\/companies\/([^/?#]+)/);
  return match?.[1] || null;
}

export function extractNextData(html) {
  if (typeof html !== 'string') return null;
  const match = html.match(/<script[^>]+__NEXT_DATA__[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

/**
 * The JSON of the current frontend's <script id="island-page-data">, or null.
 * @param {unknown} html
 */
export function extractIslandData(html) {
  if (typeof html !== 'string') return null;
  const match = html.match(/<script[^>]+\bid=["']island-page-data["'][^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

/**
 * The company record from a careers page's embedded JSON, in any of the
 * frontend shapes. Null when none carries a numeric company id.
 * @param {any} data - What extractIslandData or extractNextData returned.
 * @returns {{ id: number, domain?: string } | null}
 */
export function extractCompany(data) {
  const pageProps = data?.props?.pageProps ?? data;
  const company = (pageProps?.pageData ?? pageProps?.initialState)?.company;
  return Number.isInteger(company?.id) ? company : null;
}

/**
 * Company slugs from join.com's company sitemap, in document order, each once.
 * Only `<loc>https://join.com/companies/<slug></loc>` entries count; a deeper
 * path or another host is skipped, and XML entities in `<loc>` are decoded.
 * An empty `<urlset>` is an empty directory. A sitemap without a complete
 * `<urlset>` element, or with `<url>` or `<loc>` entries of which none yields
 * a company page, throws, so the caller keeps its last good list.
 * @param {unknown} xml
 * @returns {string[]}
 */
export function parseCompanySitemap(xml) {
  if (typeof xml !== 'string') throw new Error('join: company sitemap is not text');
  // The root element must be complete: a download cut short still opens
  // <urlset> and would pass for a shorter directory.
  if (!/<urlset\b[^>]*\/>|<urlset\b[^>]*>[\s\S]*<\/urlset\s*>/.test(xml)) {
    throw new Error('join: company sitemap has no complete <urlset> element');
  }
  const slugs = new Set();
  let locs = 0;
  for (const [, raw] of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    locs++;
    const loc = decodeEntities(raw);
    const slug = extractSlug(loc);
    if (slug && new URL(loc).pathname.replace(/\/$/, '') === `/companies/${slug}`) slugs.add(slug);
  }
  const urls = [...xml.matchAll(/<url\b/g)].length;
  if ((urls > 0 || locs > 0) && slugs.size === 0) {
    throw new Error(`join: company sitemap has ${urls} <url> and ${locs} <loc> entries but no company page among them`);
  }
  return [...slugs];
}

/**
 * The company id for a board: from the entry, from the cache, or from the
 * careers page, in that order.
 * @param {any} entry
 * @param {string} slug
 * @param {any} ctx
 * @returns {Promise<number>}
 */
async function resolveCompanyId(entry, slug, ctx) {
  if (Number.isInteger(entry?.company_id) && entry.company_id > 0) return entry.company_id;

  return cachedLookup(ctx?.idCache, slug, async () => {
    // redirect:'error' prevents SSRF via server-side redirects; the URL is a
    // fixed https://join.com/... string, so the host is pinned regardless of
    // the original careers_url.
    const html = await fetchTextWithRetry(ctx, `https://join.com/companies/${slug}`, { redirect: 'error' });
    const company = extractCompany(extractIslandData(html)) ?? extractCompany(extractNextData(html));
    if (!company) throw new Error('join: careers page has no embedded company id (island-page-data or __NEXT_DATA__)');
    return company.id;
  }, {
    isValid: (v) => Number.isInteger(v) && v > 0,
    // The job list answers a deleted company's old id with an empty list, so
    // the careers page answering 404 / 410 is the only sign it is gone.
    isGone: (err) => err?.status === 404 || err?.status === 410,
  });
}

/**
 * A ctx whose fetchJson throws a 429-shaped error when the GraphQL endpoint
 * answers with its rate-limit error, so fetchJsonWithRetry backs off on it.
 * @param {any} ctx
 */
function rateLimitAware(ctx) {
  return {
    ...ctx,
    fetchJson: async (url, opts) => {
      const json = await ctx.fetchJson(url, opts);
      const error = json?.errors?.[0];
      const message = typeof error?.message === 'string' ? error.message : '';
      if (error?.extensions?.code === RATE_LIMIT_CODE || RATE_LIMIT_RE.test(message)) {
        throw Object.assign(new Error(`join: ${message || RATE_LIMIT_CODE}`), { status: 429 });
      }
      return json;
    },
  };
}

/** @type {Provider} */
export default {
  id: 'join',

  detect(entry) {
    return extractSlug(entry.careers_url) ? { url: entry.careers_url } : null;
  },

  async fetch(entry, ctx) {
    const slug = extractSlug(entry.careers_url);
    if (!slug) throw new Error('join: cannot extract slug from careers_url');

    const companyId = await resolveCompanyId(entry, slug, ctx);

    const gqlCtx = rateLimitAware(ctx);

    // A later page that still fails after the retries keeps the pages already
    // read, reported partial (so it never reads as postings that closed); a
    // first page that fails fails the board.
    // A row without an integer id or a title is malformed: it is dropped
    // before output dedup (so it cannot shadow a valid row with the same id),
    // and still counts as progress through the raw rows.
    /** @param {any} j */
    const valid = (j) => Number.isInteger(j?.id) && typeof j.title === 'string' && j.title.trim() !== '';
    const walk = await paginate(ctx, entry, {
      start: 1,
      idOf: (j) => j.id,
      rowId: (j) => j?.id,
      delayMs: INTER_PAGE_DELAY_MS,
      fetchPage: async (page) => {
        const json = /** @type {any} */ (await fetchJsonWithRetry(gqlCtx, GRAPHQL_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            operationName: 'PublicJobsList',
            query: PUBLIC_JOBS_QUERY,
            variables: { input: { companyId, paginationPage: { page, pageSize: PAGE_SIZE }, filters: {} } },
          }),
          redirect: 'error',
        }, RETRY_POLICY));
        if (Array.isArray(json?.errors) && json.errors.length > 0) {
          throw new Error(`join: publicJobs failed: ${json.errors[0]?.message || 'unknown GraphQL error'}`);
        }
        const items = json?.data?.publicJobs?.items;
        if (!Array.isArray(items)) throw new Error('join: publicJobs response has no items array');
        // A missing or invalid page count is an unexpected envelope and fails
        // the board. 0 is a valid count: an empty board reports it. A page that
        // has jobs but a count below its own number is inconsistent, so it fails too.
        const pageCount = json.data.publicJobs.pageInfo?.pageCount;
        if (!Number.isInteger(pageCount) || pageCount < 0) {
          throw new Error(`join: publicJobs response has no valid pageInfo.pageCount (got ${JSON.stringify(pageCount)})`);
        }
        if (items.length > 0 && pageCount < page) {
          throw new Error(`join: publicJobs page ${page} has ${items.length} jobs but pageInfo.pageCount is ${pageCount}`);
        }
        return { rows: items, items: items.filter(valid), next: items.length < PAGE_SIZE && page >= pageCount ? null : page + 1 };
      },
    });
    const allItems = walk.items;

    // The URL carries the job's numeric `id`, the one identifier that stays the
    // same for the posting's whole life, so it works as the scan's dedup key.
    // The path the site itself links to is `<idParam>` (`<number>-<title>`),
    // whose number changes whenever the posting is republished; join.com
    // redirects `/companies/<slug>/<id>` to the current `<idParam>` page. The
    // slug is the company's own: the careers page answers only at it (any
    // other spelling is a redirect, which fetch refuses), so it is the same
    // whether the id came from the page or from the cache.
    // postedAt is `createdAt`, the day the posting was first created. A
    // republished posting keeps it, so a role left open for a year reads as a
    // year old. The list payload carries each posting's full body, so the
    // description costs no extra request. `language` is the posting text's
    // ISO 639-1 code.
    // Malformed rows were dropped in fetchPage (see `valid`).
    const jobs = allItems
      .map(j => {
        const postedAt = toEpochMs(j.createdAt);
        const description = htmlToText(j.descriptionHtml);
        const language = typeof j.language?.iso6391 === 'string' ? j.language.iso6391.trim() : '';
        const listingIdentity = joinListingIdentity(slug, j.id);
        return {
          title: j.title.trim(),
          url: `https://join.com/companies/${slug}/${j.id}`,
          company: entry.name,
          ...(listingIdentity ? { listingIdentity } : {}),
          location: formatLocation(j),
          ...(postedAt ? { postedAt } : {}),
          ...(description ? { description } : {}),
          ...(language ? { language } : {}),
        };
      });
    return reportWalks(jobs, 'join', entry.name, [walk.truncated]);
  },
};
