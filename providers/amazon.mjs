// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Amazon / AWS provider — hits the public amazon.jobs search JSON API.
// Auto-detects from a careers_url on `amazon.jobs`; the whole board is one
// global endpoint, so a tracked_companies entry narrows it with an `amazon:`
// config block whose keys are passed straight through as query params:
//
//   - name: Amazon / AWS
//     provider: amazon
//     amazon:
//       loc_query: Germany          # free-text location filter
//       base_query: machine learning  # optional keyword filter
//       category: software-development # optional facet (repeatable via array)
//
// result_limit is fixed at 100 (the API's hard per-page max; larger values
// return an empty `jobs`), and we page via `offset` with providers/_paginate.mjs:
// the walk ends only on the board's own end (an empty or short page, or a page
// of already-seen postings), never on a page count. An entry's `max_pages` /
// `max_jobs` is an explicit sample, reported as a partial read.
//
// Result window. amazon.jobs serves at most 10,000 results per query: past
// offset 9,900 it answers in-band "Cannot return more than 10000 results at
// once" (measured 2026-12-15; the unfiltered board also reports hits: 10000).
// A query bigger than that cannot be read whole by offset, so the walk keeps
// the 10,000 it got and reports the board partial; narrow the entry with
// facets (normalized_state_name, category, ...) until each query fits.

const PAGE_SIZE = 100; // amazon.jobs caps result_limit at 100
const ORIGIN = 'https://www.amazon.jobs';
const RESULT_WINDOW_RE = /cannot return more than (\d+) results/i;

/** The in-band refusal of an offset past the API's result window. */
export class ResultWindowError extends Error {
  walkReason = 'source-window';
}

/** @param {import('./_types.js').PortalEntry & {amazon?: Record<string, unknown>}} entry */
function buildQuery(entry, offset) {
  const cfg = entry.amazon && typeof entry.amazon === 'object' ? entry.amazon : {};
  const params = new URLSearchParams();
  // Pass config keys through verbatim (base_query, loc_query, category, …).
  // Array values are amazon.jobs facet filters and MUST use the `key[]=`
  // bracket form to filter (e.g. normalized_country_code[]=DEU); a bare
  // `key=DEU` is silently ignored and the board stays global.
  for (const [k, v] of Object.entries(cfg)) {
    if (v == null) continue;
    if (Array.isArray(v)) {
      const name = k.endsWith('[]') ? k : `${k}[]`;
      for (const item of v) params.append(name, String(item));
    } else {
      params.append(k, String(v));
    }
  }
  if (!params.has('base_query')) params.set('base_query', '');
  if (!params.has('loc_query')) params.set('loc_query', '');
  params.set('sort', cfg.sort ? String(cfg.sort) : 'recent');
  params.set('result_limit', String(PAGE_SIZE));
  params.set('offset', String(offset));
  return `${ORIGIN}/en/search.json?${params.toString()}`;
}

// amazon.jobs posted_date reads "July  3, 2026" (note the padded day);
// Date.parse handles it once whitespace is collapsed. (updated_time is a
// relative string like "10 minutes" / "about 1 hour" — unparseable, skip it.)
function toEpochMs(job) {
  const raw = job.posted_date;
  if (!raw || typeof raw !== 'string') return undefined;
  const parsed = Date.parse(raw.replace(/\s+/g, ' ').trim());
  return Number.isNaN(parsed) ? undefined : parsed;
}

// A multi-city req names only its primary city in normalized_location /
// location; every city is in `locations`, an array of JSON-encoded strings.
// Keep the primary first and join the rest with " · ", the multi-location
// shape location_filter already expects (see workable.mjs), so a req that
// also lists another city is not filtered out on its primary alone.
const str = (v) => (typeof v === 'string' ? v.trim() : '');

function formatLocation(job) {
  const primary = str(job.normalized_location) || str(job.location);
  const cities = primary ? [primary] : [];
  // Every spelling seen so far: one city can arrive as "Denver, Colorado, USA"
  // in one entry and only as "US, CO, Denver" in another.
  const seen = new Set(cities);
  for (const entry of Array.isArray(job.locations) ? job.locations : []) {
    let loc;
    try {
      loc = typeof entry === 'string' ? JSON.parse(entry) : entry;
    } catch {
      continue;
    }
    const spelled = str(loc?.location);
    const name = str(loc?.normalizedLocation) || spelled;
    // The primary may be either spelling ("Arlington, Virginia, USA" or
    // "US, VA, Arlington"), so check both before appending.
    if (name && !seen.has(name) && !seen.has(spelled)) cities.push(name);
    for (const s of [name, spelled]) if (s) seen.add(s);
  }
  return cities.join(' · ');
}

import { paginate, reportWalks } from './_paginate.mjs';

/** @type {Provider} */
export default {
  id: 'amazon',

  detect(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const url = (typeof entry.api === 'string' && entry.api.trim()) ? entry.api : (entry.careers_url || '');
    if (typeof url !== 'string' || !url.trim()) return null;
    // Match the host, not a path segment, to avoid spoofed URLs.
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      if (u.username || u.password) return null;
      const defaultPort = u.protocol === 'https:' ? '443' : '80';
      if (u.port && u.port !== defaultPort) return null;
      const host = u.hostname.replace(/\.$/, '').toLowerCase();
      if (host === 'amazon.jobs' || host.endsWith('.amazon.jobs')) return { url };
    } catch {
      /* not an absolute URL */
    }
    return null;
  },

  async fetch(entry, ctx) {
    const keyword = new URL(buildQuery(entry, 0)).searchParams.get('base_query')?.trim();
    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;

    /** @param {number} offset */
    const fetchPage = async (offset) => {
      const json = /** @type {any} */ (await ctx.fetchJson(buildQuery(entry, offset), { redirect: 'error' }));
      // amazon.jobs refuses a request in-band: HTTP 200 with an `error` string and
      // `jobs: null` ("Result limit cannot be greater than 100, ..."). Read as an
      // empty page, that ended the walk as if the board had run out. A page is
      // only a page when `jobs` is a list; an empty board answers `jobs: []`.
      if (!Array.isArray(json?.jobs)) {
        const inBand = typeof json?.error === 'string' && json.error.trim() ? json.error.trim().slice(0, 160) : '';
        // The refusal is the result window only when this request reaches past it.
        const windowSize = Number(RESULT_WINDOW_RE.exec(inBand)?.[1]);
        if (offset > 0 && windowSize > 0 && offset + PAGE_SIZE > windowSize) {
          throw new ResultWindowError(`amazon: ${entry.name} has more postings than the API's result window serves (refused offset ${offset}: "${inBand}")`);
        }
        const keys = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
        throw new Error(`amazon: unexpected response for ${entry.name} — expected jobs[], got: ${inBand ? `error "${inBand}"` : `[${keys}]`}`);
      }
      const postings = json.jobs;
      /** @type {Awaited<ReturnType<Provider['fetch']>>} */
      const items = [];
      /** @type {string[]} */
      const ids = [];
      for (const j of postings) {
        const job = toJob(j, entry);
        // Progress counts every row served: a row this provider skips is
        // identified by its content, so a page of skipped rows is not a repeat
        // unless the same rows come back.
        ids.push(job ? job.url : `row:${JSON.stringify(j)}`);
        if (job) items.push(job);
      }
      return {
        items,
        ids,
        total: Number.isInteger(json.hits) ? json.hits : null,
        next: postings.length < PAGE_SIZE ? null : offset + PAGE_SIZE,
      };
    };

    // onError 'partial' only to keep what was read when the API refuses an offset
    // past its result window; every other failure stays fatal, as before.
    const walk = await paginate(ctx, entry, { start: 0, fetchPage, idOf: (job) => job.url, onError: 'partial' });
    if (walk.error !== undefined && (probing || !(walk.error instanceof ResultWindowError))) throw walk.error;
    if (walk.error !== undefined) console.error(`⚠️  ${/** @type {Error} */ (walk.error).message}; narrow this entry with facets so each query fits`);
    const jobs = walk.items;
    if (keyword) jobs.queryScope = { config: 'amazon.base_query', queries: [keyword] };
    return reportWalks(jobs, 'amazon', entry.name, [walk.truncated]);
  },
};

/**
 * Normalize one search.json row, or null when it lacks a usable job_path or a
 * title. Exported for tests.
 * @param {any} j
 * @param {any} entry
 */
export function toJob(j, entry) {
  if (!j || typeof j !== 'object') return null;
  const path = typeof j.job_path === 'string' ? j.job_path.trim() : '';
  if (!path) return null;
  // A title is required and must be a non-empty string.
  const title = typeof j.title === 'string' ? j.title.trim() : '';
  if (!title) return null;
  let url = '';
  if (/^https?:\/\//i.test(path)) {
    try {
      const parsed = new URL(path);
      const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password && (host === 'amazon.jobs' || host.endsWith('.amazon.jobs'))) {
        url = parsed.href;
      }
    } catch {
      return null;
    }
  } else if (!path.startsWith('//')) {
    url = ORIGIN + (path.startsWith('/') ? path : '/' + path);
  }
  if (!url) return null;
  return {
    title,
    url,
    company: (typeof j.company_name === 'string' && j.company_name.trim()) ? j.company_name.trim() : (typeof entry.name === 'string' ? entry.name.trim() : ''),
    location: formatLocation(j),
    postedAt: toEpochMs(j),
  };
}
