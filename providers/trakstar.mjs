// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// Trakstar Hire provider (→ tracked_companies:). The product was Recruiterbox.
// A tenant board is https://<client>.hire.trakstar.com (legacy host
// <client>.recruiterbox.com). The public Frontend API needs no key:
//
//   GET https://jsapi.recruiterbox.com/v1/openings?client_name=<client>&limit=N&offset=N
//   → { meta: { offset, limit, total | total_count },
//       objects: [{ id, title, description, location: { city, state, country },
//         allows_remote, hosted_url, close_date, ... }] }
//
// limit is honoured (max 250). The walk ends only on proof the board is done
// (providers/_paginate.mjs): a short or empty page, or a page of openings already
// seen. meta.total is not an end (a reported total can be stale or clamped). An
// entry `max_pages` is an explicit, reported sample; ctx.maxPages a silent probe bound. An unknown client is
// HTTP 400, not an empty objects array. close_date is when the opening
// closes, and created_on is not in the list payload, so jobs have no
// postedAt. The request URL is rebuilt from the fixed API host plus a
// charset-checked client name. robots.txt disallows /prepare* only.

const API_HOST = 'jsapi.recruiterbox.com';
const HIRE_SUFFIX = '.hire.trakstar.com';
const LEGACY_SUFFIX = '.recruiterbox.com';
const RESERVED = new Set(['www', 'jsapi', 'api', 'app', 'mail', 'support', 'help', 'status', 'blog', 'docs']);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const PAGE_SIZE = 100;
const PAGE_DELAY_MS = 200;

/**
 * One label before a known suffix, or the client_name on the Frontend API URL.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function extractClient(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  let candidate = null;
  if (host === API_HOST) {
    if (!/^\/v1\/openings\/?$/.test(u.pathname)) return null;
    candidate = u.searchParams.get('client_name');
  } else if (host.endsWith(HIRE_SUFFIX)) {
    candidate = host.slice(0, -HIRE_SUFFIX.length);
  } else if (host.endsWith(LEGACY_SUFFIX)) {
    candidate = host.slice(0, -LEGACY_SUFFIX.length);
  }
  if (!candidate || candidate.includes('.')) return null;
  candidate = candidate.toLowerCase();
  if (RESERVED.has(candidate) || !SLUG_RE.test(candidate)) return null;
  return candidate;
}

/**
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {string | null}
 */
export function resolveClient(entry) {
  return extractClient(entry?.api) || extractClient(entry?.careers_url);
}

/** @param {unknown} value @returns {string} */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * @param {any} row
 * @returns {string}
 */
export function jobLocation(row) {
  const loc = row?.location && typeof row.location === 'object' ? row.location : {};
  const place = [loc.city, loc.state, loc.country].map(text).filter(Boolean).join(', ');
  if (row?.allows_remote === true) return place ? `Remote (${place})` : 'Remote';
  return place;
}

/**
 * hosted_url is kept only when it is https on this client's own board host.
 * @param {any} row
 * @param {string} client
 * @returns {string | null}
 */
function postingUrl(row, client) {
  const hireHost = `${client}.hire.trakstar.com`;
  const legacyHost = `${client}.recruiterbox.com`;
  if (typeof row?.hosted_url === 'string' && row.hosted_url.trim()) {
    try {
      const u = new URL(row.hosted_url.trim());
      const host = u.hostname.toLowerCase();
      if (u.protocol === 'https:' && (host === hireHost || host === legacyHost)) return u.href;
    } catch {
      // Fall through and rebuild from the id.
    }
  }
  const id = row?.id;
  if (id === undefined || id === null || id === '') return null;
  const encoded = safeEncodeURIComponent(id);
  if (!encoded) return null;
  return `https://${hireHost}/jobs/${encoded}/`;
}

/**
 * @param {any} json
 * @param {string} company
 * @param {string} client
 */
export function parseTrakstarPage(json, company, client) {
  const rows = json && Array.isArray(json.objects) ? json.objects : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`trakstar: unexpected response, expected objects[], got: [${got}]`);
  }
  const meta = json.meta && typeof json.meta === 'object' ? json.meta : {};
  const totalRaw = typeof meta.total === 'number' ? meta.total : meta.total_count;
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : null;
  const jobs = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const title = typeof row.title === 'string' ? row.title.replace(/\s+/g, ' ').trim() : '';
    const url = postingUrl(row, client);
    if (!title || !url) continue;
    /** @type {import('./_types.js').Job} */
    const job = { title, url, company, location: jobLocation(row) };
    if (typeof row.description === 'string') {
      const description = htmlToText(row.description);
      if (description) job.description = description;
    }
    jobs.push(job);
  }
  // Every raw row counts as progress (a dropped row is not "nothing new"): by its id, else its content.
  const rawIds = rows.map((r) => (r && typeof r === 'object' && r.id != null ? `id:${r.id}` : `#${JSON.stringify(r)}`));
  return { rawCount: rows.length, rawIds, total, jobs };
}

/** @type {Provider} */
export default {
  id: 'trakstar',

  detect(entry) {
    const client = resolveClient(entry);
    return client ? { url: `https://${API_HOST}/v1/openings?client_name=${client}` } : null;
  },

  async fetch(entry, ctx) {
    const client = resolveClient(entry);
    if (!client) {
      throw new Error(`trakstar: cannot derive the client name for ${entry?.name}. Set careers_url to https://<client>.hire.trakstar.com`);
    }
    const ctxMaxPages = Number(ctx?.maxPages);
    const probing = Number.isInteger(ctxMaxPages) && ctxMaxPages > 0;

    const walk = await paginate(ctx, entry, {
      start: 0,
      idOf: (job) => job.url,
      // A later-page failure keeps the pages read (reported partial); a probe needs the error as is.
      onError: probing ? 'throw' : 'partial',
      fetchPage: async (offset, index) => {
        if (index > 0) await sleep(PAGE_DELAY_MS, ctx);
        const apiUrl = `https://${API_HOST}/v1/openings?client_name=${client}&limit=${PAGE_SIZE}&offset=${offset}`;
        const parsed = parseTrakstarPage(await fetchJsonWithRetry(ctx, apiUrl, { redirect: 'error' }), entry.name, client);
        return {
          items: parsed.jobs,
          ids: parsed.rawIds,
          total: parsed.total,
          // A short page is the walk's own end.
          next: parsed.rawCount < PAGE_SIZE ? null : offset + parsed.rawCount,
        };
      },
    });
    if (walk.error) {
      const message = walk.error instanceof Error ? walk.error.message : String(walk.error);
      console.error(`⚠️  trakstar: ${entry.name} page ${walk.pages + 1} failed: ${message}`);
    }
    return reportWalks(walk.items, 'trakstar', entry.name, [walk.truncated]);
  },
};
