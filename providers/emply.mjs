// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchTextWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

// Emply provider (Danish ATS) — a single-company adapter for `tracked_companies:`.
//
// Every customer has a career site at `https://<tenant>.career.emply.com/`.
// Its vacancy-list page is server-rendered with the whole list embedded as a
// JavaScript call, `proceedBatch({ vacancies : JSON.parse('[...]') })`: a
// single-quoted JS string holding a JSON array of the open jobs (title, URL
// slug, short id, publish and deadline dates, department, location). No login,
// cookie or token is needed, and one request holds the whole board; there is
// no pagination and no per-posting request.
//
// Config: `careers_url` is the link to the career site's vacancy list, as the
// employer's page links it. The page path is localised and differs per tenant
// (`/`, `/en/available-positions`, `/da/ledige-stillinger`, ...), so the path
// of that link is the one thing read from it; the origin is always rebuilt as
// `https://<tenant>.career.emply.com`. A link to a different page of the same
// site (home, a single ad) is not a vacancy list and throws. A path that the
// site redirects (for example a bare `/` that answers 301 to the localised
// home) is refused like every redirect: use the vacancy list's own link. The
// employer's branded domain is never claimed.
//
// Failure answers: a page without the `proceedBatch({ vacancies ...` call
// throws; a call whose array is empty is an empty board. Postings without a URL
// slug are skipped, because their page needs one (`/ad/<slug>/<shortId>`); a
// posting that carries an external ad link (`externalCseAdLink`, https) uses
// that, the employer's own page, as its URL.

const TENANT_RE = /^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$/;
const HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?)\.career\.emply\.com$/;
// The string body is matched escape-aware: an escaped quote (\') followed by `)` is title text, not the end.
const LIST_RE = /proceedBatch\(\s*\{\s*vacancies\s*:\s*JSON\.parse\(\s*'((?:[^'\\]|\\[\s\S])*)'\s*\)/;
const MAX_PATH = 200;

/**
 * The tenant and page path of a `<tenant>.career.emply.com` link, or null.
 * @param {unknown} raw
 * @returns {{ tenant: string, path: string } | null}
 */
export function boardFromUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const m = u.hostname.replace(/\.$/, '').toLowerCase().match(HOST_RE);
  if (!m || !TENANT_RE.test(m[1]) || u.pathname.length > MAX_PATH) return null;
  return { tenant: m[1], path: u.pathname };
}

/** @param {import('./_types.js').PortalEntry} entry */
function boardOf(entry) {
  return boardFromUrl(entry?.api) ?? boardFromUrl(entry?.careers_url);
}

/** Undo the escapes of a single-quoted JS string body (the result is JSON text). */
function unescapeJs(/** @type {string} */ s) {
  return s.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, e) => {
    if (e.length > 1) return String.fromCharCode(parseInt(e.slice(1), 16));
    return /** @type {Record<string, string>} */ ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' })[e] ?? e;
  });
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (!value || typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @param {unknown} v */
function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * The employer's external ad link, accepted only as plain https.
 * @param {unknown} raw
 */
function externalUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Map one vacancy to a Job, or null when it lacks a title or a usable URL.
 * @param {any} v
 * @param {string} tenant
 * @param {string} companyName
 */
export function parseEmplyVacancy(v, tenant, companyName) {
  if (!v || typeof v !== 'object') return null;
  const title = str(v.title);
  if (!title) return null;
  let url = externalUrl(v.externalCseAdLink);
  if (!url) {
    const slug = typeof v.titleAsUrl === 'string' ? safeEncodeURIComponent(v.titleAsUrl.trim()) : null;
    const shortId = typeof v.shortId === 'string' || typeof v.shortId === 'number' ? safeEncodeURIComponent(String(v.shortId).trim()) : null;
    if (!slug || !shortId) return null;
    url = `https://${tenant}.career.emply.com/ad/${slug}/${shortId}`;
  }
  /** @type {import('./_types.js').Job} */
  const job = { title, url, company: companyName, location: str(v.location) };
  const department = str(v.department);
  if (department) job.department = department;
  const postedAt = toEpochMs(v.published) ?? toEpochMs(v.created);
  if (postedAt !== undefined) job.postedAt = postedAt;
  const id = typeof v.id === 'string' ? v.id : '';
  if (/^[\w-]{1,64}$/.test(id)) job.listingIdentity = { ats_provider: 'emply', board_slug: tenant, posting_id: id };
  return job;
}

/**
 * Read a vacancy-list page. Throws unless it carries the `proceedBatch` call
 * with a JSON array.
 * @param {string} html
 * @param {string} tenant
 * @param {string} companyName
 */
export function parseEmplyPage(html, tenant, companyName) {
  const m = typeof html === 'string' ? html.match(LIST_RE) : null;
  if (!m) {
    throw new Error(`emply: no vacancy list (proceedBatch({ vacancies ...) on the page for ${tenant}; use the link of the career site's vacancy list page`);
  }
  let list;
  try {
    list = JSON.parse(unescapeJs(m[1]));
  } catch {
    throw new Error(`emply: the vacancy list on the page for ${tenant} is not valid JSON (markup changed?)`);
  }
  if (!Array.isArray(list)) {
    const got = list && typeof list === 'object' ? Object.keys(list).join(', ') : list === null ? 'null' : typeof list;
    throw new Error(`emply: unexpected vacancy list for ${tenant} — expected an array, got: [${got}]`);
  }
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  for (const v of list) {
    const job = parseEmplyVacancy(v, tenant, companyName);
    if (!job || seen.has(job.url)) continue;
    seen.add(job.url);
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'emply',

  detect(entry) {
    const board = boardOf(entry);
    return board ? { url: `https://${board.tenant}.career.emply.com${board.path}` } : null;
  },

  async fetch(entry, ctx) {
    const board = boardOf(entry);
    if (!board) {
      throw new Error(`emply: no <tenant>.career.emply.com link in careers_url/api for ${entry?.name}`);
    }
    const html = await fetchTextWithRetry(ctx, `https://${board.tenant}.career.emply.com${board.path}`, { redirect: 'error', headers: { accept: 'text/html' } });
    return parseEmplyPage(html, board.tenant, entry.name);
  },
};
