// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Comeet (Spark Hire Recruit) provider — hits the public, no-auth careers API.
//
// The positions endpoint needs BOTH a company-uid and a per-tenant token:
//   https://www.comeet.co/careers-api/2.0/company/<uid>/positions?token=<token>
// Two ways to give it:
//   - `api:` (or `careers_url:`) set to that full careers-api URL; used as is.
//   - `careers_url:` set to the Comeet-hosted careers page,
//     https://www.comeet.com/jobs/<slug>/<uid> (or any posting under it). That
//     public page assigns the tenant record, token included, to
//     `COMPANY_DATA = {...};` for its own apply widget, so the provider reads
//     the token there (one page request, kept in ctx.idCache) and builds the
//     API URL itself. A branded careers page on the company's own domain is
//     not claimed: it names no uid.
// The API host is a single fixed origin, so the SSRF defence pins hostname to
// www.comeet.co AND requires the /careers-api/ path prefix (rather than a
// per-tenant subdomain regex). The careers page is fetched from the fixed
// https://www.comeet.com origin, rebuilt from the validated slug and uid.

import { cachedLookup } from './_cached-lookup.mjs';
import { workplaceField } from './_workplace-type.mjs';

const COMEET_API_HOST = 'www.comeet.co';
// Comeet documents its posting links on www.comeet.co/jobs/<slug>/<uid>/...; that
// host answers a 301 to the same path on www.comeet.com. Only the /jobs/ shape
// is read here (parseComeetCareersPage checks the path), so the careers-api
// path on the same host is still not a page, and the page itself is always
// fetched from the fixed .com origin rebuilt from the slug and uid.
const COMEET_PAGE_HOSTS = new Set(['www.comeet.com', 'comeet.com', 'www.comeet.co']);
// Company uids seen on live boards: "30.005", "D1.00C", "5A.002".
const COMEET_UID = /^[0-9A-F]{1,8}\.[0-9A-F]{1,8}$/i;
const COMEET_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// Tokens seen on live boards are 26-36 uppercase hex characters; any
// alphanumeric run is accepted, nothing that could break out of the query.
const COMEET_TOKEN = /^[0-9A-Za-z]{8,128}$/;

/**
 * The tenant a Comeet-hosted careers page (or a posting under it) belongs to.
 * Exported for unit tests.
 *
 * @param {unknown} raw
 * @returns {{ slug: string, uid: string } | null}
 */
export function parseComeetCareersPage(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;
  if (!COMEET_PAGE_HOSTS.has(parsed.hostname.replace(/\.$/, '').toLowerCase())) return null;
  const [jobs, slug, uid] = parsed.pathname.split('/').filter(Boolean);
  if (jobs !== 'jobs' || !slug || !uid) return null;
  if (!COMEET_SLUG.test(slug) || !COMEET_UID.test(uid)) return null;
  return { slug, uid };
}

/** @param {{ slug: string, uid: string }} tenant */
function careersPageUrl({ slug, uid }) {
  return `https://www.comeet.com/jobs/${slug}/${uid}`;
}

/**
 * Read the careers-api token for `uid` from a Comeet careers page. Throws,
 * without the token in the message, when the page has no record for that
 * tenant. Exported for unit tests.
 *
 * @param {string} html
 * @param {string} uid
 * @returns {string}
 */
export function extractComeetToken(html, uid) {
  const match = String(html ?? '').match(/^\s*COMPANY_DATA\s*=\s*(\{.*\})\s*;?\s*$/m);
  if (!match) throw new Error(`comeet: careers page for ${uid} has no COMPANY_DATA record`);
  let record;
  try {
    record = JSON.parse(match[1]);
  } catch {
    throw new Error(`comeet: careers page for ${uid} has a COMPANY_DATA record that is not JSON`);
  }
  if (!record || typeof record !== 'object' || String(record.company_uid ?? '').toUpperCase() !== uid.toUpperCase()) {
    throw new Error(`comeet: careers page for ${uid} describes another company (company_uid ${JSON.stringify(record?.company_uid ?? null)})`);
  }
  const token = record.token;
  if (typeof token !== 'string' || !COMEET_TOKEN.test(token)) {
    throw new Error(`comeet: careers page for ${uid} carries no usable careers-api token`);
  }
  return token;
}

/** @param {unknown} raw */
function isComeetApiUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.replace(/\.$/, '').toLowerCase();
  return (
    parsed.protocol === 'https:' &&
    !parsed.username &&
    !parsed.password &&
    (!parsed.port || parsed.port === '443') &&
    hostname === COMEET_API_HOST &&
    parsed.pathname.startsWith('/careers-api/')
  );
}

/** @param {string} url */
function assertComeetUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`comeet: invalid URL: ${redactToken(url)}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`comeet: URL must use HTTPS: ${redactToken(url)}`);
  if (parsed.username || parsed.password) throw new Error(`comeet: URL must not include credentials: ${redactToken(url)}`);
  if (parsed.port && parsed.port !== '443') throw new Error(`comeet: unexpected port "${parsed.port}" in ${redactToken(url)}`);
  const hostname = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (hostname !== COMEET_API_HOST)
    throw new Error(`comeet: untrusted hostname "${parsed.hostname}" — must be ${COMEET_API_HOST}`);
  if (!parsed.pathname.startsWith('/careers-api/'))
    throw new Error(`comeet: URL path must be the careers-api endpoint: ${redactToken(url)}`);
  parsed.hostname = hostname;
  return parsed.href;
}

// Redact the per-tenant ?token= so neither the (informational, possibly-logged)
// DetectHit url nor a thrown validation error carries the secret. Best-effort:
// falls back to a regex strip when the value can't be parsed as a URL.
function redactToken(url) {
  try {
    const parsed = new URL(url);
    if (parsed.searchParams.has('token')) parsed.searchParams.set('token', 'REDACTED');
    return parsed.href;
  } catch {
    return typeof url === 'string' ? url.replace(/([?&]token=)[^&#]*/gi, '$1REDACTED') : url;
  }
}

/** @param {import('./_types.js').PortalEntry} entry */
function resolveApiUrl(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (isComeetApiUrl(entry.api)) return assertComeetUrl(entry.api);
  // careers_url may also be the full careers-api URL itself.
  if (isComeetApiUrl(entry.careers_url)) return assertComeetUrl(entry.careers_url);
  return null;
}

/**
 * The careers-api URL for a careers-page entry: the token comes from the page,
 * or from ctx.idCache (keyed by slug/uid) when it was read there in the last 30 days.
 *
 * @param {{ slug: string, uid: string }} tenant
 * @param {any} ctx
 */
async function resolveApiUrlFromPage(tenant, ctx) {
  const pageUrl = careersPageUrl(tenant);
  const token = await cachedLookup(ctx?.idCache, `${tenant.slug}/${tenant.uid}`, async () => {
    let html;
    try {
      // Fixed https://www.comeet.com origin. redirect:'manual' only to name the
      // failure: an unknown slug or uid answers 302 to the Comeet home page,
      // and that redirect is reported, never followed.
      html = await ctx.fetchText(pageUrl, { redirect: 'manual' });
    } catch (err) {
      if (err?.status >= 300 && err?.status < 400) {
        const where = typeof err.location === 'string' && err.location ? err.location : 'another page';
        throw Object.assign(
          new Error(`comeet: careers page ${pageUrl} redirects to ${where}; check the slug and uid in careers_url, or set api: to the careers-api URL`),
          { status: err.status },
        );
      }
      throw err;
    }
    return extractComeetToken(html, tenant.uid);
  }, {
    isValid: (v) => typeof v === 'string' && COMEET_TOKEN.test(v),
    // The page no longer served for this tenant: drop the cached token.
    isGone: (err) => err?.status === 404 || err?.status === 410 || (err?.status >= 300 && err?.status < 400),
  });
  const url = new URL(`https://${COMEET_API_HOST}/careers-api/2.0/company/${tenant.uid}/positions`);
  url.searchParams.set('token', token);
  return assertComeetUrl(url.href);
}

// NaN-safe Date.parse — `|| undefined` would also coerce a valid epoch 0.
function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @type {Provider} */
export default {
  id: 'comeet',

  detect(entry) {
    const apiUrl = resolveApiUrl(entry);
    // The DetectHit url is informational (the framework may log it), so strip
    // the secret ?token= before returning it — fetch() re-resolves the real
    // URL from the entry, so redaction here is safe.
    if (apiUrl) return { url: redactToken(apiUrl) };
    const tenant = parseComeetCareersPage(entry?.careers_url);
    return tenant ? { url: careersPageUrl(tenant) } : null;
  },

  async fetch(entry, ctx) {
    let apiUrl = resolveApiUrl(entry);
    if (!apiUrl) {
      const tenant = parseComeetCareersPage(entry?.careers_url);
      if (!tenant) {
        throw new Error(`comeet: cannot derive API URL for ${entry.name} (set careers_url: to https://www.comeet.com/jobs/<slug>/<uid>, or api: to the full careers-api positions URL)`);
      }
      apiUrl = await resolveApiUrlFromPage(tenant, ctx);
    }
    assertComeetUrl(apiUrl);
    // redirect:'error' prevents SSRF via server-side redirects; combined with
    // assertComeetUrl above it guarantees the final hostname stays www.comeet.co.
    const json = await ctx.fetchJson(apiUrl, { redirect: 'error' });
    return parseComeetResponse(json, entry.name);
  },
};

/**
 * Parse a Comeet careers-api positions response. Exported for unit tests.
 *
 * Comeet returns a top-level ARRAY of position objects:
 *   [{ name, workplace_type, location: { name, is_remote }, url_active_page,
 *      url_comeet_hosted_page, time_updated, ... }]
 *
 * - url: prefer `url_active_page` (the tenant's live careers page), fall back to
 *   `url_comeet_hosted_page` (the Comeet-hosted page). Both are public, display-
 *   only URLs (recorded in the pipeline/history, never server-fetched here), so
 *   they are NOT host-locked. Require a well-formed https: URL; a position whose
 *   two URLs are both missing/non-https/malformed is dropped (url is the dedup key).
 * - location: `location.name`, appending "Remote" when `location.is_remote`.
 * - workplaceType: from the position's top-level `workplace_type` ("On-site",
 *   "Hybrid" or "Remote"), falling back to `location.is_remote` (true →
 *   "remote") when `workplace_type` is empty, independently of the location
 *   text; omitted when neither says so, so workplace_filter treats it as
 *   unknown rather than on-site.
 *
 * @param {any} json
 * @param {string} companyName
 * @returns {Array<{title: string, url: string, company: string, location: string, postedAt?: number}>}
 */
export function parseComeetResponse(json, companyName) {
  // [] is an empty board. Any other body ({}, { error }, a bare string) is a
  // changed or failing API and must not read as a board with no open roles
  // (ADDING_A_PROVIDER.md, "Defensive parsing"; #6906).
  if (!Array.isArray(json)) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`comeet: unexpected response for ${companyName} — expected an array of positions, got: [${got}]`);
  }
  const positions = json;
  return positions
    .map(row => {
      // Coerce each row to a safe object so null / non-object members can't throw.
      const j = (row && typeof row === 'object') ? row : {};
      // Resolve a display-only https URL; drop the position if none is usable.
      let url = '';
      for (const rawUrl of [j.url_active_page, j.url_comeet_hosted_page]) {
        if (typeof rawUrl !== 'string' || !rawUrl) continue;
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
            url = parsed.href;
            break;
          }
        } catch {
          // malformed active URL → try the hosted fallback
        }
      }

      const loc = j.location && typeof j.location === 'object' ? j.location : {};
      const remote = loc.is_remote ? 'Remote' : '';
      const base = (typeof loc.name === 'string' && loc.name.trim()) ? loc.name.trim() : '';
      // Append "Remote" only when the base location doesn't already say so.
      const location = remote && !/remote/i.test(base)
        ? [base, remote].filter(Boolean).join(', ')
        : base;
      // workplace_type is Comeet's documented work model ("On-site", "Hybrid",
      // "Remote"); location.is_remote is the deprecated fallback and is used
      // only when workplace_type is empty.
      const workplace = (typeof j.workplace_type === 'string' && j.workplace_type.trim())
        ? j.workplace_type.trim()
        : remote;

      return {
        title: (typeof j.name === 'string' ? j.name.trim() : ''),
        url,
        location,
        company: companyName,
        ...workplaceField(workplace),
        postedAt: toEpochMs(j.time_updated),
      };
    })
    .filter(job => job.title && job.url);
}
