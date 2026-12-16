// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Bulldogjob provider (job_boards:) — Polish tech job board, bulldogjob.pl.
//
// There is no public JSON API: the listing pages are server-rendered by
// Next.js and carry the postings in the embedded `__NEXT_DATA__` blob
// (props.pageProps.jobs, 50 per page, with props.pageProps.totalCount).
// Filters live in the path, so the entry's careers_url is the search the user
// built on the site, e.g.
//   https://bulldogjob.pl/companies/jobs/s/role,devops/experienceLevel,medium/city,Remote
// and pagination is a trailing `/page,N` segment on that same path. The bare
// search root `/companies/jobs/s` answers 404 and `/companies/jobs` answers
// 403, so every request carries an explicit `/page,N` (page 1 included).
// Observed live (2026-10): the whole board is ~930 postings over 19 pages.
//
// robots.txt (checked 2026-10) disallows /auth, /page, /feeds, /account,
// /salaryBrackets and a few other root paths under `User-agent: *` — none of
// them covers the /companies/jobs listing paths this provider reads.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const ORIGIN = 'https://bulldogjob.pl';
const ALLOWED_HOSTS = new Set(['bulldogjob.pl', 'www.bulldogjob.pl']);
const LISTING_ROOT = '/companies/jobs';
const JOB_BASE = `${ORIGIN}/companies/jobs/`;

const PAGE_SIZE = 50; // what the site serves per listing page (slugState.perPage)
// No page cap: the walk (providers/_paginate.mjs) ends on the board's own proof —
// a short or empty page, or a page of postings already seen. totalCount never
// ends it (a reported total is not proof). A `max_pages` / `max_jobs` on the
// entry is an explicit sample, reported as a partial read.
const PAGE_DELAY_MS = 250; // polite pacing between listing pages

/**
 * Parse and validate a Bulldogjob listing URL from portals.yml.
 * @param {unknown} raw
 * @returns {URL | null}
 */
function parseListingUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const path = parsed.pathname.replace(/\/+$/, '');
  if (path !== LISTING_ROOT && !path.startsWith(`${LISTING_ROOT}/`)) return null;
  return parsed;
}

/**
 * Build the filter part of the search path from a listing URL: the segments
 * after `/companies/jobs/s/`, minus any `page,N` segment the user copied along.
 * Any other path under /companies/jobs (the root, a single posting) maps to the
 * whole board. Only the host is a trust boundary; the path is rebuilt here from
 * its own segments under the fixed origin.
 * @param {URL} parsed
 * @returns {string} e.g. `/companies/jobs/s/role,devops`
 */
export function buildSearchPath(parsed) {
  const segments = parsed.pathname.split('/').filter(Boolean);
  // ['companies', 'jobs', 's', 'role,devops', ...]
  const filters = segments[2] === 's'
    ? segments.slice(3).filter((seg) => seg !== '.' && seg !== '..' && !/^page,\d+$/i.test(seg))
    : [];
  return [`${LISTING_ROOT}/s`, ...filters].join('/');
}

/**
 * @param {string} searchPath
 * @param {number} page 1-based
 */
export function pageUrl(searchPath, page) {
  return `${ORIGIN}${searchPath}/page,${page}`;
}

/** @param {unknown} html */
export function extractNextData(html) {
  if (typeof html !== 'string') return null;
  const match = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

/** @param {unknown} value */
function safeHttpsUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** @param {any} job */
function jobLocation(job) {
  const parts = [];
  if (job?.remote === true) parts.push('Remote');
  const city = String(job?.city || '').trim();
  if (city) parts.push(city);
  return parts.join(', ');
}

/**
 * Parse one listing page. Throws when the page is not the documented shape
 * (no __NEXT_DATA__, or pageProps.jobs is not an array); returns rows: []
 * for a well-formed page with no postings.
 * @param {unknown} html
 * @returns {{ total: number | null, rawCount: number, rows: import('./_types.js').Job[], ids: string[] }}
 */
export function parseBulldogjobPage(html) {
  const data = extractNextData(html);
  const pageProps = data?.props?.pageProps;
  const list = pageProps && Array.isArray(pageProps.jobs) ? pageProps.jobs : null;
  if (!list) {
    const got = pageProps && typeof pageProps === 'object'
      ? `pageProps keys: [${Object.keys(pageProps).join(', ')}]`
      : (data ? 'no props.pageProps' : 'no __NEXT_DATA__ block');
    throw new Error(`bulldogjob: unexpected listing page — expected props.pageProps.jobs[], got ${got}`);
  }
  const total = Number.isInteger(pageProps.totalCount) ? pageProps.totalCount : null;
  const rows = [];
  // One id per posting served, kept or dropped, so a page of malformed rows
  // still counts as progress for the pagination walk.
  const ids = list.map((job, i) => (typeof job?.id === 'string' && job.id.trim() ? job.id.trim() : `#${i}:${JSON.stringify(job)}`));
  for (const job of list) {
    if (!job || typeof job !== 'object') continue;
    const id = typeof job.id === 'string' ? job.id.trim() : '';
    const title = typeof job.position === 'string' ? job.position.trim() : '';
    if (!id || !title) continue;
    const encodedId = safeEncodeURIComponent(id);
    if (encodedId === null) continue;
    /** @type {import('./_types.js').Job} */
    const row = {
      title,
      // An external apply link, when the posting has one, is the employer's
      // own page (Source Indexing Policy rule 2); the board page is the fallback.
      url: safeHttpsUrl(job.redirectTo) || `${JOB_BASE}${encodedId}`,
      company: String(job?.company?.name || '').trim(),
      location: jobLocation(job),
    };
    if (typeof job.locale === 'string' && job.locale.trim()) row.language = job.locale.trim();
    rows.push(row);
  }
  return { total, rawCount: list.length, rows, ids };
}

/** @type {Provider} */
export default {
  id: 'bulldogjob',

  detect(entry) {
    const parsed = parseListingUrl(entry?.careers_url) || parseListingUrl(entry?.api);
    return parsed ? { url: parsed.href } : null;
  },

  async fetch(entry, ctx) {
    const parsed = parseListingUrl(entry?.careers_url) || parseListingUrl(entry?.api);
    if (!parsed) {
      throw new Error('bulldogjob: careers_url must be an https://bulldogjob.pl/companies/jobs… listing URL');
    }
    const searchPath = buildSearchPath(parsed);

    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;

    /** @param {number} page */
    const fetchPage = async (page) => {
      if (page > 1) await sleep(PAGE_DELAY_MS, ctx);
      const html = await fetchTextWithRetry(ctx, pageUrl(searchPath, page), { redirect: 'error' });
      let parsedPage;
      try {
        parsedPage = parseBulldogjobPage(html);
      } catch (err) {
        // A page that is not the documented shape fails the scan on any page, as it always did.
        throw Object.assign(/** @type {Error} */ (err), { bulldogjobShape: true });
      }
      // Short or empty page (counted on what the source returned, not on rows kept): the board ended.
      return {
        items: parsedPage.rows,
        ids: parsedPage.ids,
        next: parsedPage.rawCount < PAGE_SIZE ? null : page + 1,
        total: parsedPage.total,
      };
    };

    // The first page failing, or any failure during a health probe, is the
    // board's real state: propagate it unwrapped. A later page failing in a
    // scan keeps what was read and reports the board partial.
    const walk = await paginate(ctx, entry, { start: 1, fetchPage, idOf: (j) => j.url, onError: probing ? 'throw' : 'partial' });
    if (/** @type {any} */ (walk.error)?.bulldogjobShape) throw walk.error;
    const jobs = walk.items;
    if (walk.error) console.error(`⚠️  bulldogjob: ${entry.name} stopped at page ${walk.pages + 1} (${jobs.length} jobs kept): ${/** @type {any} */ (walk.error)?.message}`);
    reportWalks(jobs, 'bulldogjob', entry.name, [walk.truncated]);
    return jobs;
  },
};
