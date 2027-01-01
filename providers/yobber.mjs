// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Yobber provider — a single-company ATS adapter for `tracked_companies:`.
// Yobber (a Swedish recruitment service) serves each employer's board at
// `https://nya.yobber.se/<company-slug>/jobs`. The page is a single-page app
// that reads its postings straight from a hosted Supabase (PostgREST) API with
// the public "anon" client key that ships in the app itself.
//
// What this provider reads, honestly stated: the Supabase project URL and the
// anon key are NOT stored in this repository. At run time it loads the app's
// index page, finds the app's own script bundle, and reads the public client
// configuration out of that bundle, exactly as a browser does. The key must
// decode as a JWT with `role: anon` (anything else is refused) and the project
// host must be `<ref>.supabase.co`. It then makes the same two read-only
// queries the company page makes: `companies_public` by slug, and
// `job_listings` for that company (active, listed, newest first).
//
// The bundle is about 1 MB, so each scan of a Yobber entry downloads it once
// (the provider keeps no cache of its own). If Yobber moves its client
// configuration out of the bundle the provider throws a descriptive error.
//
//   - name: Example employer
//     careers_url: https://nya.yobber.se/example-ab-12345/jobs
//     max_pages: 10   # optional (100 postings per page, default 10, max 50)
//
// A slug the API does not know throws (404); a company with no open postings
// is an empty board. The posting URL is the company page's own
// `/<slug>/jobs/<posting id>` route.

import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry, fetchTextWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const BOARD_HOST = 'nya.yobber.se';
const ORIGIN = `https://${BOARD_HOST}`;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
// First path segments of the app that are routes, not company slugs.
const RESERVED = new Set(['assets', 'api', 'auth', 'login', 'admin', 'static', 'jobs', 'employer', 'privacy', 'terms', 'about', 'blog', 'help']);
// The complete project host: `https://<ref>.supabase.co.evil.example` is not a Supabase URL.
const SUPABASE_URL_RE = /https:\/\/([a-z0-9]{10,40})\.supabase\.co(?![A-Za-z0-9-]|\.[A-Za-z0-9])/;
const JWT_RE = /["'`](eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})["'`]/g;
const BUNDLE_PATH_RE = /^\/assets\/[A-Za-z0-9._-]+\.js$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = 'id,title,description,location,municipality,city,profession,created_at';

export const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 10;
const MAX_PAGES_CAP = 50;
const INTER_PAGE_DELAY_MS = 250;
const BUNDLE_DELAY_MS = 1000;
const MAX_BUNDLES = 3;

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The company slug of a `nya.yobber.se/<slug>/...` URL in `api` or
 * `careers_url`, trying each field in turn; the rest of the path, the query and
 * any port are never read.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {string | null}
 */
export function resolveSlug(entry) {
  for (const value of [entry?.api, entry?.careers_url]) {
    if (typeof value !== 'string' || !value.trim()) continue;
    let parsed;
    try {
      parsed = new URL(value.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hostname.toLowerCase() !== BOARD_HOST) continue;
    const slug = parsed.pathname.split('/')[1]?.toLowerCase() ?? '';
    if (SLUG_RE.test(slug) && !RESERVED.has(slug)) return slug;
  }
  return null;
}

/** @param {import('./_types.js').PortalEntry} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (!value || typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Script bundle paths named by the app's index page, the entry module ("main-*") first. @param {unknown} html */
export function bundlePaths(html) {
  if (typeof html !== 'string') return [];
  const paths = [...new Set([...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+\.js)["']/g)].map((m) => m[1]))]
    .filter((p) => BUNDLE_PATH_RE.test(p));
  return paths.sort((a, b) => Number(/\/main-/.test(b)) - Number(/\/main-/.test(a)));
}

/**
 * The Supabase project URL and public anon key in a bundle's text, or null.
 * Only a `*.supabase.co` host and a JWT whose role claim is `anon` qualify.
 * @param {unknown} js
 * @returns {{ url: string, key: string } | null}
 */
export function clientConfigFromBundle(js) {
  if (typeof js !== 'string') return null;
  const ref = js.match(SUPABASE_URL_RE)?.[1];
  if (!ref) return null;
  for (const m of js.matchAll(JWT_RE)) {
    try {
      const claims = JSON.parse(Buffer.from(m[1].split('.')[1], 'base64url').toString('utf8'));
      if (claims?.role === 'anon') return { url: `https://${ref}.supabase.co`, key: m[1] };
    } catch { /* not a JWT after all */ }
  }
  return null;
}

/** @param {any} ctx */
async function loadClientConfig(ctx) {
  const html = await fetchTextWithRetry(ctx, `${ORIGIN}/`, { redirect: 'error' });
  const bundles = bundlePaths(html).slice(0, MAX_BUNDLES);
  if (!bundles.length) throw new Error('yobber: no script bundle found on the app index page');
  for (const [i, path] of bundles.entries()) {
    if (i > 0) await sleep(BUNDLE_DELAY_MS, ctx);
    const config = clientConfigFromBundle(await fetchTextWithRetry(ctx, `${ORIGIN}${path}`, { redirect: 'error', timeoutMs: 40_000 }));
    if (config) return config;
  }
  throw new Error('yobber: public client configuration not found in the app bundles');
}

/**
 * @param {any} row
 * @param {string} slug
 * @param {string} company
 * @returns {import('./_types.js').Job | null}
 */
export function parseListing(row, slug, company) {
  if (!row || typeof row !== 'object') return null;
  const title = decodeEntities(text(row.title));
  const id = typeof row.id === 'string' ? row.id : '';
  const seg = id && id === id.trim() ? safeEncodeURIComponent(id) : null;
  if (!title || !seg) return null;
  const location = [text(row.city) || text(row.municipality), text(row.location)].filter((x, i, a) => x && a.indexOf(x) === i).join(', ');
  /** @type {import('./_types.js').Job} */
  const job = { title, url: `${ORIGIN}/${slug}/jobs/${seg}`, company, location };
  const postedAt = toEpochMs(row.created_at);
  if (postedAt !== undefined) job.postedAt = postedAt;
  const description = htmlToText(typeof row.description === 'string' ? row.description : '');
  if (description) job.description = description;
  if (!/[\u0000-\u001f\u007f]/u.test(id)) job.listingIdentity = { ats_provider: 'yobber', board_slug: slug, posting_id: id };
  return job;
}

/** @type {Provider} */
export default {
  id: 'yobber',

  detect(entry) {
    const slug = resolveSlug(entry);
    return slug ? { url: `${ORIGIN}/${slug}/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`yobber: no nya.yobber.se/<company-slug> board in careers_url/api for ${entry?.name}`);
    const probing = Number(ctx?.maxPages) > 0;
    const pagesToFetch = probing ? Math.min(resolveMaxPages(entry), Number(ctx.maxPages)) : resolveMaxPages(entry);

    const config = await loadClientConfig(ctx);
    const headers = { apikey: config.key, Authorization: `Bearer ${config.key}`, Accept: 'application/json' };
    const rest = (/** @type {string} */ query) => `${config.url}/rest/v1/${query}`;

    const companies = await fetchJsonWithRetry(ctx, rest(`companies_public?select=id,name,slug&slug=eq.${encodeURIComponent(slug)}`), { redirect: 'error', headers });
    if (!Array.isArray(companies)) throw new Error(`yobber: unexpected companies_public response — expected an array, got ${typeof companies}`);
    const company = companies[0];
    if (!company) throw Object.assign(new Error(`yobber: no company with slug ${slug}`), { status: 404 });
    if (typeof company.id !== 'string' || !UUID_RE.test(company.id)) throw new Error('yobber: companies_public row has no usable id');
    const name = text(company.name) || text(entry?.name);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();
    let stoppedAtCap = false;
    for (let page = 0; page < pagesToFetch; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const query = `job_listings?select=${COLUMNS}&company_id=eq.${company.id}&is_active=eq.true&status=eq.active&is_unlisted=eq.false`
        + `&order=created_at.desc&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`;
      const rows = await fetchJsonWithRetry(ctx, rest(query), { redirect: 'error', headers });
      if (!Array.isArray(rows)) throw new Error(`yobber: unexpected job_listings response — expected an array, got ${rows && typeof rows === 'object' ? `[${Object.keys(rows).join(', ')}]` : typeof rows}`);
      for (const row of rows) {
        const job = parseListing(row, slug, name);
        if (job && !seen.has(job.url)) {
          seen.add(job.url);
          jobs.push(job);
        }
      }
      if (rows.length < PAGE_SIZE) break;
      if (page === pagesToFetch - 1 && !probing) stoppedAtCap = true;
    }
    if (stoppedAtCap) {
      console.warn(`yobber: ${entry.name} has more than ${pagesToFetch * PAGE_SIZE} postings; raise max_pages on this entry`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
