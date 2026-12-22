// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { safeEncodeURIComponent } from './_safe-url.mjs';

// JibeApply provider — hits the /api/jobs endpoint on the same hostname.
// Auto-detects from careers_url pattern `https://<slug>.jibeapply.com`.
// iCIMS acquired Jibe in 2019; some tenants run it on a branded custom
// domain instead. The JSON API at /api/jobs is stable across all tenants.

// Safety cap on pagination — applied regardless of what the upstream reports
// as totalCount, so a misbehaving/compromised API can't drive this into
// fetching thousands of pages. Every known real tenant (10/page) stays well
// under the default of 50 pages (500 jobs); override with `max_pages` on the
// portal entry for a tenant that genuinely exceeds it — each page is a
// sequential round-trip, so raising the default for everyone isn't free.
const DEFAULT_MAX_PAGES = 50;
const MAX_PAGES_CAP = 500;

// Fallback page size when a response carries no jobs and no usable `count`
// (e.g. an empty first page). Confirmed live against real tenants — JibeApply
// reports this as `filter.displayLimit` and it has been 10 on every tenant
// observed so far.
const DEFAULT_PAGE_SIZE = 10;

// Opt-in per entry: `page_size: N` sends `limit=N` so each request returns up to N
// postings (measured on careers.petsmart.com: limit=100 returns 100 and `page` then
// counts in those units). Fewer, larger requests reach more of a big board for the
// same politeness (robots.txt there is `Allow: /`, crawl-delay 5). Default is
// unchanged: no `limit` is sent unless the entry sets it.
const MAX_PAGE_SIZE = 100;

/** Resolve an explicit page size: a positive integer `page_size`, capped; null = not set. */
function resolvePageSize(entry) {
  const v = entry?.page_size;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGE_SIZE);
  return null;
}

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped. */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function toApiUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  if (!/^[a-z0-9-]+\.jibeapply\.com$/i.test(u.hostname)) return null;
  if (!u.pathname.startsWith('/api/')) {
    u.pathname = '/api' + (u.pathname.startsWith('/') ? u.pathname : '/' + u.pathname);
  }
  return u.href;
}

// Validate an explicit entry.api URL (any HTTPS hostname — used for iCIMS-hosted,
// branded JibeApply sites that share the same JSON schema).
function validateExplicitApi(apiUrl) {
  let u;
  try { u = new URL(apiUrl); } catch { return null; }
  return u.protocol === 'https:' ? u.href : null;
}

export function parseJibeapplyResponse(json, entry) {
  let origin = '';
  try { origin = new URL(entry.careers_url || '').origin; } catch { /* ignore */ }
  // careers_url isn't required to be a well-formed absolute URL for fetch()
  // to succeed (an explicit entry.api bypasses it entirely — see toApiUrl
  // callers below) — fall back to api's origin so job URLs stay absolute
  // instead of silently degrading to a relative "/jobs/<slug>" path.
  if (!origin) {
    try { origin = new URL(entry.api || '').origin; } catch { /* ignore */ }
  }
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const slugVal = (v) => (typeof v === 'string' ? v.trim() : (typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : ''));
  const items = Array.isArray(json?.jobs) ? json.jobs : [];
  return items
    .map(item => {
      if (item == null || typeof item !== 'object') return null;
      const d = item.data && typeof item.data === 'object' ? item.data : item;
      const title = str(d.title);
      const slug = slugVal(d.slug) || slugVal(d.req_id);
      if (!title || !slug) return null;
      // A lone surrogate in slug throws URIError out of encodeURIComponent and
      // aborts the whole page's .map(); drop just this job (the trailing
      // .filter(Boolean) removes the null).
      const encodedSlug = safeEncodeURIComponent(slug);
      if (encodedSlug === null) return null;
      return {
        title,
        url: `${origin}/jobs/${encodedSlug}`,
        company: str(d.hiring_organization) || str(entry.name),
        location: str(d.full_location) || [str(d.city), str(d.country)].filter(Boolean).join(', '),
      };
    })
    .filter(Boolean);
}

/** @type {Provider} */
export default {
  id: 'jibeapply',

  detect(entry) {
    const url = entry.careers_url;
    if (typeof url !== 'string') return null;
    const apiUrl = toApiUrl(url);
    if (!apiUrl) return null;
    return { url: apiUrl };
  },

  async fetch(entry, ctx) {
    const url = entry.careers_url;
    if (typeof url !== 'string' || !url) throw new Error('jibeapply: careers_url required');

    // Prefer an explicit entry.api (allows iCIMS-hosted, branded JibeApply sites
    // that share the same JSON schema but aren't on jibeapply.com).
    const apiUrl = (typeof entry.api === 'string' && validateExplicitApi(entry.api))
      || toApiUrl(url);
    if (!apiUrl) throw new Error(`jibeapply: cannot derive API URL for ${entry.name}`);
    const requestedSize = resolvePageSize(entry);
    let firstUrl = apiUrl;
    if (requestedSize) {
      const u1 = new URL(apiUrl);
      u1.searchParams.set('limit', String(requestedSize));
      firstUrl = u1.toString();
    }
    const first = await ctx.fetchJson(firstUrl, { redirect: 'error' });
    const total = first.totalCount ?? 0;
    // Use the actual number of items returned as page size — some implementations
    // set `count` to the total rather than the per-page count.
    const pageSize = first.jobs?.length || first.count || DEFAULT_PAGE_SIZE;
    const allJobs = [...(first.jobs ?? [])];
    // Set when the board is cut short (page cap or a failed page), so a caller can tell a
    // partial board from a complete one without reading stderr (the workdayTruncated convention).
    let truncated = false;
    let pageFailed = false;

    if (total > pageSize && pageSize > 0) {
      // A health probe (verify-portals passes ctx.maxPages) caps the walk too.
      const probeMax = Number(ctx.maxPages) > 0 ? Number(ctx.maxPages) : Infinity;
      const maxPages = Math.min(resolveMaxPages(entry), probeMax);
      const pages = Math.min(Math.ceil(total / pageSize), maxPages);
      // Sequential, not concurrent (mirrors providers/4dayweek.mjs, thehub.mjs,
      // arbeitnow.mjs, workday.mjs) — a single tenant's API has no reason to
      // receive a burst of parallel requests, and a mid-run failure stops
      // cleanly with whatever pages were already gathered instead of
      // discarding them (Promise.all would fail the whole batch on one error).
      for (let page = 2; page <= pages; page++) {
        const u2 = new URL(firstUrl);
        u2.searchParams.set('page', String(page));
        let json;
        try {
          json = await ctx.fetchJson(u2.toString(), { redirect: 'error' });
        } catch (err) {
          // A health probe (ctx.maxPages set) must see the failure, not first-page jobs as success.
          if (ctx.maxPages != null) throw err;
          pageFailed = true;
          console.error(`⚠️  jibeapply: ${entry.name} page ${page} fetch failed — ${err.message} (returning ${allJobs.length} jobs fetched so far)`);
          truncated = true;
          break;
        }
        allJobs.push(...(json.jobs ?? []));
      }

      // The cap is silent by design (it's a safety net, not a working limit),
      // but a tenant that actually exceeds it needs to be surfaced —
      // otherwise the user has no way to notice postings are missing from
      // their scan.
      // Not when a page failed: the scan stopped on the fetch error, already reported above.
      if (!pageFailed && probeMax === Infinity && Math.ceil(total / pageSize) > maxPages) {
        truncated = true;
        const atCap = maxPages >= MAX_PAGES_CAP;
        if (atCap) {
          // Raising max_pages cannot help here: the provider ceiling is the limit.
          const hint = pageSize < MAX_PAGE_SIZE
            ? ` — set page_size (up to ${MAX_PAGE_SIZE}) on this portal entry to read more postings per request`
            : ` — narrow the board with a filter in the entry's api URL (e.g. a location query)`;
          console.error(
            `⚠️  jibeapply: ${entry.name} is still cut short at the provider ceiling of ${MAX_PAGES_CAP} pages ` +
            `(fetched ${allJobs.length} of ${total}); max_pages is already at its cap, so raising it changes nothing${hint}`,
          );
        } else {
          console.error(
            `⚠️  jibeapply: ${entry.name} has more postings than max_pages allows ` +
            `(fetched ${allJobs.length} of ${total}) — ` +
            `set max_pages on this portal entry to raise the cap (current: ${maxPages})`,
          );
        }
      }
    }

    const result = parseJibeapplyResponse({ jobs: allJobs }, entry);
    if (truncated) /** @type {any} */ (result).jibeapplyTruncated = true;
    return result;
  },
};
