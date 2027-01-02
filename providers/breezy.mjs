// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Breezy HR provider — hits the public per-tenant board feed.
// Auto-detects from careers_url pattern `https://<tenant>.breezy.hr[/...]`.
// Per-tenant subdomains are the variable part, so SSRF defence uses a regex
// match on `<safe-tenant>.breezy.hr` rather than a static allowlist (same
// approach as the recruitee / bamboohr providers).
//
// Breezy boards expose every published position as a public JSON array at
// `<tenant>.breezy.hr/json` — title, absolute url, location, and a published
// date, all in the list payload at zero token cost (no per-job request, so the
// scanner stays zero-token). Breezy's authenticated REST API (api.breezy.hr) is
// intentionally NOT used; only the public board feed.

import { compensationCurrency, compensationPeriod, parseAnnualCompensation } from './_salary-text.mjs';
import { workplaceField } from './_workplace-type.mjs';

const BREEZY_HOST_RE = /^[a-z0-9][a-z0-9-]*\.breezy\.hr$/;

/** @param {string} url */
function assertBreezyUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`breezy: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`breezy: URL must use HTTPS: ${url}`);
  if (parsed.username || parsed.password) throw new Error(`breezy: URL must not include credentials: ${url}`);
  const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (!BREEZY_HOST_RE.test(host)) {
    throw new Error(`breezy: untrusted hostname "${parsed.hostname}" — must match <tenant>.breezy.hr`);
  }
  return url;
}

/**
 * Resolve the tenant origin (`https://<tenant>.breezy.hr`) from an entry.
 * Honours an explicit `api:` URL, else parses `careers_url`.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {string | null}
 */
function resolveOrigin(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const rawApi = typeof entry.api === 'string' ? entry.api : '';
  const rawCareers = typeof entry.careers_url === 'string' ? entry.careers_url : '';
  const raw = (rawApi || rawCareers).trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
  if (!BREEZY_HOST_RE.test(host)) return null;
  return `https://${host}`;
}

/** @type {Provider} */
export default {
  id: 'breezy',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}/json` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`breezy: cannot derive API URL for ${entry.name}`);
    const apiUrl = `${origin}/json`;
    assertBreezyUrl(apiUrl);
    // redirect:'error' + the host check above keep the final hostname pinned to
    // the tenant — a server-side redirect can't bounce us off-domain (SSRF).
    const json = /** @type {any} */ (await ctx.fetchJson(apiUrl, { redirect: 'error' }));
    return parseBreezyResponse(json, entry.name);
  },
};

/**
 * Whole-word, case-insensitive containment (same check as recruitee's
 * containsWholeWord), so "Niger, Sokoto, NG" is seen to already name "NG".
 * @param {string} text
 * @param {string} word
 */
import { hasWholeWord as containsWholeWord } from './_country.mjs';
import { isWorkModelOnly } from './greenhouse.mjs';

/**
 * Append `country` to a ready-made location name that doesn't already name it.
 * Breezy's `location.name` is often just "Seattle, WA" while `country.name`
 * carries the country — reading only the name hid it from location_filter, so
 * a US-only posting slipped past a "United States" block entry (the reverse
 * face of the Ashby primary-location bug fixed in providers/ashby.mjs).
 * @param {string} name
 * @param {unknown} country
 */
function withCountry(name, country) {
  const c = typeof country === 'string' ? country.trim() : '';
  return c && !containsWholeWord(name, c) ? `${name}, ${c}` : name;
}

/**
 * One Breezy location object as a place: the ready-made `name` with its country,
 * else city / state / country. No work model. `state` is `{ id, name }` on live
 * boards.
 * @param {any} loc
 */
function placeName(loc) {
  if (!loc || typeof loc !== 'object') return '';
  const country = loc.country?.name;
  if (typeof loc.name === 'string' && loc.name.trim()) return withCountry(loc.name.trim(), country);
  const state = typeof loc.state === 'string' ? loc.state : loc.state?.name;
  return [loc.city, state, country].filter(Boolean).join(', ');
}

/**
 * Every place a position is open in, the primary `location` first, then the
 * rest of `locations[]` (which lists the primary again), deduplicated.
 * @param {any} position
 * @returns {string[]}
 */
function placeNames(position) {
  const places = [];
  for (const loc of [position.location, ...(Array.isArray(position.locations) ? position.locations : [])]) {
    const place = placeName(loc);
    if (place && !places.some((p) => p.toLowerCase() === place.toLowerCase())) places.push(place);
  }
  return places;
}

/**
 * Parse a Breezy `<tenant>.breezy.hr/json` response. Exported for unit tests.
 *
 * Breezy returns a top-level array of positions:
 *   [{ name, url, published_date?, salary?,
 *      location: { name?, city?, state?, country?: { name }, is_remote?,
 *                  remote_details?: { value, label } },
 *      locations?: [ ...same shape, the primary included ] }]
 *
 * - url: Breezy supplies an absolute posting URL on the tenant domain
 *   (`https://<tenant>.breezy.hr/p/<id>-<slug>`); it is the Job contract's dedup
 *   key. The per-offer URL is display-only (recorded in the pipeline/history,
 *   never server-fetched here), so it is not host-locked — only a well-formed
 *   `https:` URL is required; rows without one are dropped.
 * - location: prefer the ready-made `location.name` (with `country.name`
 *   appended when the name doesn't already contain it); else assemble from
 *   city / state / country.name. A position open in several places lists them
 *   all in `locations[]`; they are joined with " · ", as ashby does, so a
 *   location_filter on any of them sees it, and `Job.locations` gets one entry
 *   per place (#9861). The work model is appended unless the place
 *   already says it: "Hybrid" when `location.remote_details.value` is "hybrid",
 *   else "Remote" when `is_remote` is truthy. Live boards set `is_remote` on a
 *   hybrid position too, and give the work model in `remote_details.value`
 *   ("remote", "remote-location" or "hybrid"; checked 2026-11-26).
 * - workplaceType: the same two fields, read into the Job's work-model field
 *   independently of the location text: "hybrid" when `remote_details.value`
 *   is "hybrid", else "remote" when `is_remote` is truthy. A position with
 *   neither carries no work model, so the field stays unset and
 *   workplace_filter treats it as unknown rather than on-site.
 * - postedAt: parsed from the ISO `published_date` when present and valid — Breezy
 *   gives it for free in the list payload, so recency consumers can use it.
 * - salary: only explicitly annual amounts, since the same field also carries hourly rates.
 *
 * @param {any} json
 * @param {string} companyName
 * @returns {import('./_types.js').Job[]}
 */
export function parseBreezyResponse(json, companyName) {
  // [] is an empty board. Any other body ({}, { error }, a bare string) is a
  // changed or failing API and must not read as a board with no open roles
  // (ADDING_A_PROVIDER.md, "Defensive parsing"; #6906).
  if (!Array.isArray(json)) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`breezy: unexpected response for ${companyName} — expected an array of positions, got: [${got}]`);
  }
  const rows = json;
  const out = [];
  for (const j of rows) {
    if (!j || !j.name) continue;

    // Resolve the posting URL (dedup key). Require a well-formed https: URL;
    // a non-https or malformed/missing URL drops the row.
    let url = '';
    const rawUrl = typeof j.url === 'string' ? j.url : '';
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) url = parsed.href;
      } catch { /* malformed → drop */ }
    }
    if (!url) continue;

    const loc = j.location || {};
    const workModel = loc.remote_details?.value === 'hybrid' ? 'Hybrid' : loc.is_remote ? 'Remote' : '';
    const places = placeNames(j);
    const base = places.join(' · ');
    const location = workModel && !base.toLowerCase().includes(workModel.toLowerCase())
      ? [base, workModel].filter(Boolean).join(places.length > 1 ? ' · ' : ', ')
      : base;
    const locations = places.filter((place) => !isWorkModelOnly(place));

    /** @type {import('./_types.js').Job} */
    const job = {
      title: String(j.name),
      url,
      company: companyName,
      location,
      ...(locations.length > 0 ? { locations } : {}),
      ...workplaceField(workModel),
    };

    if (typeof j.published_date === 'string' && j.published_date.trim()) {
      const ts = Date.parse(j.published_date);
      if (!Number.isNaN(ts)) job.postedAt = ts;
    }

    // In "Monthly salary: USD 10,000 (plus annual bonus)", only the bonus is annual.
    const salary = typeof j.salary === 'string'
      ? j.salary.replace(/\b(?:annual|yearly)\s+(?:performance\s+)?bonus(?:es)?\b/gi, 'bonus')
      : '';
    if (salary && compensationPeriod(salary) === 'annual') {
      const amount = parseAnnualCompensation(salary);
      if (amount && amount.max > 0) {
        const currency = compensationCurrency(salary);
        job.salary = { min: amount.min, max: amount.max, ...(currency ? { currency } : {}) };
      }
    }

    out.push(job);
  }
  return out;
}
