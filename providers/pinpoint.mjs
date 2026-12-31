// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Pinpoint provider — hits the public per-tenant postings.json feed.
// Auto-detects from careers_url pattern `https://<slug>.pinpointhq.com`.
//
// Pinpoint's postings.json is public, zero-auth and returns every active
// posting for the tenant in a single call:
//   https://<slug>.pinpointhq.com/postings.json
// Response shape: { data: [ { title, url, path, location: { name, city,
//   province, ... }, job: { department, division, ... }, compensation, ... } ] }
//
// Per-tenant subdomains are the variable part — SSRF defence uses a regex
// match on `<safe-slug>.pinpointhq.com` rather than a static allowlist, the
// same approach as the recruitee provider.

import { workplaceField } from './_workplace-type.mjs';

// The tenant label must be a valid DNS label: it may contain hyphens but must
// not start or end with one (so `acme-.pinpointhq.com` is rejected). The
// optional trailing group keeps single-character labels (e.g. `a.pinpointhq.com`)
// valid. detect() and fetch() both route through this constant via
// resolveApiUrl()/assertPinpointUrl(), so the stricter check applies everywhere.
const PINPOINT_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.pinpointhq\.com$/;

/** @param {string} url */
function assertPinpointUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`pinpoint: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`pinpoint: URL must use HTTPS: ${url}`);
  if (parsed.username || parsed.password) throw new Error(`pinpoint: URL must not include credentials: ${url}`);
  if (parsed.port && parsed.port !== '443') throw new Error(`pinpoint: unexpected port "${parsed.port}" in ${url}`);
  const hostname = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (!PINPOINT_HOST_RE.test(hostname)) {
    throw new Error(`pinpoint: untrusted hostname "${parsed.hostname}" — must match <slug>.pinpointhq.com`);
  }
  return url;
}

function resolveApiUrl(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const raw = typeof entry.careers_url === 'string' ? entry.careers_url : '';
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const hostname = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (!PINPOINT_HOST_RE.test(hostname)) return null;
  return `https://${hostname}/postings.json`;
}

/**
 * The posting's ATS-native identity: the tenant label of the board's host
 * (`<slug>.pinpointhq.com`, already checked by PINPOINT_HOST_RE) and the
 * posting's `id` from the payload, which Pinpoint writes as a string of digits
 * (never parsed out of `url` or `path`). Anything else, a number or a string
 * with a leading zero included, gives no identity, so that one posting has one
 * form and that row falls back to URL dedup.
 * Exported for unit tests.
 *
 * @param {string | null | undefined} slug
 * @param {unknown} id
 * @returns {{ats_provider: 'pinpoint', board_slug: string, posting_id: string} | undefined}
 */
export function pinpointListingIdentity(slug, id) {
  if (typeof slug !== 'string' || slug === '' || slug !== slug.trim() || /[\u0000-\u001f\u007f]/u.test(slug)) return undefined;
  if (typeof id !== 'string' || !/^[1-9][0-9]*$/.test(id)) return undefined;
  return { ats_provider: 'pinpoint', board_slug: slug, posting_id: id };
}

/** @type {Provider} */
export default {
  id: 'pinpoint',

  detect(entry) {
    const apiUrl = resolveApiUrl(entry);
    return apiUrl ? { url: apiUrl } : null;
  },

  async fetch(entry, ctx) {
    const apiUrl = resolveApiUrl(entry);
    if (!apiUrl) throw new Error(`pinpoint: cannot derive API URL for ${entry.name}`);
    assertPinpointUrl(apiUrl);
    // redirect:'error' prevents SSRF via server-side redirects
    const json = await ctx.fetchJson(apiUrl, { redirect: 'error' });
    return parsePinpointResponse(json, entry.name, new URL(apiUrl).hostname.split('.')[0]);
  },
};

// Certain Pinpoint tenants — apparently abandoned trial/demo accounts, not
// every possible <slug> — still answer 200 with well-formed, plausible-
// looking job data instead of 404ing (#4190). A genuinely nonexistent slug
// DOES 404 normally (verified live), so this is not a blanket "any slug
// resolves" catch-all; a cross-slug liveness probe would not detect it.
// Verified live against 6 unrelated companies with no real Pinpoint board
// (Telefonica, NTT Data, Michael Page, Robert Walters, Adevinta, TravelPerk):
// each of their tenants returns one of two canned postings ("Head of DEI -
// UK" / "Head of DEI - Belfast"), and both embed the exact same malformed
// YouTube attachment in their description — a doubled
// "/embed/https://www.youtube.com/embed/<id>" URL for video id pFxm6fszrpw,
// byte-for-byte identical across every tenant probed. That specific artifact
// is Pinpoint's own onboarding-video filler, not something any real
// employer's job description would independently reproduce, so it is a safe,
// low-false-positive marker for "this posting is seeded demo content, not a
// real opening" — the title text alone ("Head of DEI - UK") is not used as
// the signal, since a real employer could plausibly post that exact title.
const PINPOINT_DEMO_VIDEO_MARKER = 'youtube.com/embed/https://www.youtube.com/embed/pFxm6fszrpw';

function isPinpointDemoPosting(j) {
  const description = typeof j?.description === 'string' ? j.description : '';
  return description.includes(PINPOINT_DEMO_VIDEO_MARKER);
}

/**
 * The posting's yearly pay, when the board shows it. Pinpoint sends the bounds
 * and the currency as their own fields, so nothing is read out of the display
 * text. A hidden range, or pay by the hour, month or two weeks, gives no salary.
 *
 * @param {any} j
 * @returns {{min: number, max: number, currency: string} | undefined}
 */
function pinpointSalary(j) {
  if (j.compensation_visible !== true || j.compensation_frequency !== 'year') return undefined;
  /** @param {unknown} v */
  const toAmount = (v) => {
    // Number() turns true into 1 and null or '' into 0, so only numbers and non-blank strings get through.
    if (typeof v !== 'number' && !(typeof v === 'string' && v.trim() !== '')) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const min = toAmount(j.compensation_minimum);
  // A 0 maximum states no pay, while a 0 minimum beside a real maximum is a lower bound.
  const max = toAmount(j.compensation_maximum) || undefined;
  // A single bound fills both. With no amount above 0 there is no pay to report.
  const high = max ?? (min || undefined);
  if (high === undefined) return undefined;
  const low = min ?? high;
  const currency = typeof j.compensation_currency === 'string' ? j.compensation_currency.trim().toUpperCase() : '';
  return { min: Math.min(low, high), max: Math.max(low, high), currency };
}

/**
 * Parse a Pinpoint /postings.json response. Exported for unit tests.
 *
 * Pinpoint returns:
 *   { data: [{ title, url, path, location: { name, city, province, ... }, ... }] }
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `title`, trimmed.
 *   - url:      `url` — an absolute posting URL on the tenant's own
 *               `<slug>.pinpointhq.com` host. It is display-only (written to the
 *               pipeline and scan history, never server-fetched here), so it is
 *               not host-locked; the requirement is a well-formed `https:` URL.
 *   - location: prefer the display `location.name`; otherwise assemble from
 *               `location.city` / `location.province`.
 *   - company:  the source carries no per-posting company name (each feed is a
 *               single tenant), so it is sourced from the portal entry name,
 *               mirroring the recruitee provider.
 *   - salary:   `compensation_minimum` / `compensation_maximum` /
 *               `compensation_currency`, only for a visible yearly range.
 *
 * Rows missing a usable title or a valid `https:` URL are dropped — an empty
 * URL would corrupt the scanner's URL-based dedup key. A row identified as
 * Pinpoint's own seeded demo content (see isPinpointDemoPosting, #4190) is
 * dropped too, so a tenant serving only demo postings resolves as empty
 * rather than as a live board with fake jobs.
 *
 * @param {any} json
 * @param {string} companyName
 * @param {string|null} [boardSlug] The tenant label the board was fetched at; without it no row carries a `listingIdentity`.
 * @returns {Array<{title: string, url: string, company: string, location: string, salary?: {min: number, max: number, currency: string}, listingIdentity?: {ats_provider: 'pinpoint', board_slug: string, posting_id: string}}>}
 */
export function parsePinpointResponse(json, companyName, boardSlug = null) {
  // { data: [] } is an empty board. Any other envelope ({}, { error }, a bare
  // string) is a changed or failing API and must not read as a board with no
  // open roles (ADDING_A_PROVIDER.md, "Defensive parsing"; #6906).
  const postings = json && Array.isArray(json.data) ? json.data : null;
  if (!postings) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`pinpoint: unexpected response for ${companyName} — expected data[], got: [${got}]`);
  }
  return postings
    .map(j => {
      if (!j || typeof j !== 'object') return null;
      if (isPinpointDemoPosting(j)) return null;

      const title = typeof j.title === 'string' ? j.title.trim() : '';
      if (!title) return null;

      // url: require a well-formed https: URL (display-only; see doc above).
      let url = '';
      const rawUrl = typeof j.url === 'string' ? j.url.trim() : '';
      if (rawUrl) {
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) url = parsed.href;
        } catch {
          // malformed URL → leave url = '' → dropped below
        }
      }
      if (!url) return null;

      // location: prefer the display name, else assemble from city/province.
      const loc = j?.location && typeof j.location === 'object' ? j.location : {};
      const name = typeof loc.name === 'string' ? loc.name.trim() : '';
      const city = typeof loc.city === 'string' ? loc.city.trim() : '';
      const province = typeof loc.province === 'string' ? loc.province.trim() : '';
      const location = name || [city, province].filter(Boolean).join(', ');

      // `workplace_type` is the board's own work model (onsite / hybrid /
      // remote). Without it a remote role only read as remote when its office
      // label happened to say so, and workplace_filter saw no type at all
      // (#9860).
      const listingIdentity = pinpointListingIdentity(boardSlug, j?.id);
      const salary = pinpointSalary(j);
      return {
        title,
        url,
        location,
        company: companyName,
        ...workplaceField(j?.workplace_type),
        ...(salary ? { salary } : {}),
        ...(listingIdentity ? { listingIdentity } : {}),
      };
    })
    .filter(Boolean);
}
