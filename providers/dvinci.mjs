// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { countryNameFromIso } from './_country.mjs';
import { departmentTeamFields } from './_department-team.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry } from './_http.mjs';
import { coerceId } from './_ids.mjs';
import { compensationCurrency, compensationPeriod, parseAnnualCompensation } from './_salary-text.mjs';

// d.vinci provider (tracked_companies:) — the applicant tracking system
// of d.vinci HR-Systems GmbH. Every tenant publishes its open postings
// as one public, no-auth JSON array at `{origin}/jobPublication/list.json`, the
// feed d.vinci documents for embedding a job list into a careers site. The
// whole board arrives in one response (no pagination) with the posting text,
// so `description` is filled at no extra request.
//
// Hosts: tenants run on `<tenant>.dvinci-hr.com` (auto-detected) or on their
// own domain (d.vinci's own careers site is dein-weg-zu.dvinci.de). A branded
// host is never auto-detected: set `provider: dvinci` and the provider reads
// that host's feed, with the central IP guard as the SSRF protection (same
// shape as providers/phenom.mjs). Either way only the hostname is taken from
// the entry; the path is the provider's own.
//
// Observed live 2026-12-07: hansgrohe.dvinci-hr.com (57 postings) and
// dein-weg-zu.dvinci.de (1 posting) return the same row shape.

const DVINCI_HOST_RE = /^[a-z0-9][a-z0-9-]*\.dvinci-hr\.com$/;
const FEED_PATH = '/jobPublication/list.json';
// The feed carries every posting's full text: 1.3 MB for 57 postings (about
// 23 KB each, measured 2026-12-07), so the shared 10 MB cap would fail a board
// past roughly 440 postings. 32 MB and 30 s fit about 1,400.
export const DVINCI_MAX_BYTES = 32 * 1024 * 1024;
export const DVINCI_TIMEOUT_MS = 30_000;

/**
 * The tenant origin (`https://<host>`) for an entry, or null. A
 * `*.dvinci-hr.com` host is always accepted; any other host only when the
 * entry names this provider explicitly.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {string | null}
 */
export function resolveOrigin(entry) {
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
  if (!host) return null;
  if (!DVINCI_HOST_RE.test(host) && entry.provider !== 'dvinci') return null;
  return `https://${host}`;
}

/**
 * The normalized URL when `value` is an https URL without credentials, else ''.
 * @param {unknown} value
 */
function httpsUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : '';
  } catch {
    return '';
  }
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Annual salary from d.vinci's preformatted range ("88,000.00 to 102,000.00 EUR
 * gross per year", "50.000,00 bis 65.000,00 EUR brutto pro Jahr"). Undefined
 * for any other period or text without two figures.
 * @param {unknown} text
 */
export function parseDvinciSalary(text) {
  if (typeof text !== 'string' || !text.trim() || compensationPeriod(text) !== 'annual') return undefined;
  const amount = parseAnnualCompensation(text.replace(/\s+(?:to|bis)\s+/i, ' - '));
  if (!amount || !(amount.max > 0)) return undefined;
  const currency = compensationCurrency(text);
  return { min: amount.min, max: amount.max, ...(currency ? { currency } : {}) };
}

/**
 * Parse a d.vinci `jobPublication/list.json` response. Exported for unit tests.
 *
 * Shape (one row per publication):
 *   [{ id, language, position, jobPublicationURL, applicationFormURL?, startDate?,
 *      introduction?, tasks?, profile?, weOffer?,
 *      jobOpening: { reference?, department?, salaryRange?,
 *                    workingTimes?: [{ internalName }],
 *                    locations?: [{ name, country?: { name, isoA2 } }], location? } }]
 *
 * - url: the absolute `jobPublicationURL`, https only; when it is null, the
 *   `applicationFormURL` without its `/apply` suffix.
 * - postedAt: the publication's `startDate` when set. `jobOpening.createdDate`
 *   is when the requisition was opened, often months before publication, so it
 *   is not used.
 * - listingIdentity: the publication `id`; `requisitionId`: the employer's
 *   `jobOpening.reference`.
 *
 * @param {any} json
 * @param {string} companyName
 * @param {string} host  The tenant hostname, the board namespace of listingIdentity.
 */
export function parseDvinciResponse(json, companyName, host) {
  // [] is an empty board. Any other body is a changed or failing feed and must
  // not read as a board with no open roles (ADDING_A_PROVIDER.md, §2).
  if (!Array.isArray(json)) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`dvinci: unexpected response for ${companyName} — expected an array of publications, got: [${got}]`);
  }
  const out = [];
  for (const j of json) {
    if (!j || typeof j !== 'object') continue;
    const title = typeof j.position === 'string' ? j.position.trim() : '';
    if (!title) continue;

    // A tenant that turns off d.vinci's posting pages sends jobPublicationURL
    // null (heo-jobs.dvinci-hr.com, all 36 postings, 2026-12-07). The form URL
    // without `/apply` is then the posting's address, which d.vinci forwards to
    // its application entry page.
    const formUrl = httpsUrl(j.applicationFormURL);
    const url = httpsUrl(j.jobPublicationURL)
      || (/\/jobs\/\d+\/apply$/.test(formUrl) ? formUrl.slice(0, -'/apply'.length) : '');
    if (!url) continue;

    const opening = j.jobOpening && typeof j.jobOpening === 'object' ? j.jobOpening : {};
    const places = Array.isArray(opening.locations) ? opening.locations : [];
    const locations = places
      .map((l) => (l && typeof l.name === 'string' ? l.name.trim() : ''))
      .filter(Boolean);
    // The places carry only city names; the country name lets location_filter
    // admit them. The feed localizes `country.name` per request ("Germany" to
    // curl, "Deutschland" to Node's fetch, observed 2026-12-07), so the English
    // name comes from the ISO code, the localized one only when the code is unusable.
    const codes = [...new Set(places
      .map((l) => (l && countryNameFromIso(l.country?.isoA2) ? l.country.isoA2.trim().toUpperCase() : ''))
      .filter(Boolean))];
    const countries = [...new Set(places
      .map((l) => (l ? countryNameFromIso(l.country?.isoA2)
        || (typeof l.country?.name === 'string' ? l.country.name.trim() : '') : ''))
      .filter(Boolean))];
    const cityText = locations.length ? locations.join(', ')
      : typeof opening.location === 'string' ? opening.location.trim() : '';
    const location = [cityText, ...countries].filter(Boolean).join(', ');

    const description = htmlToText(
      [j.introduction, j.tasks, j.profile, j.weOffer].filter((s) => typeof s === 'string' && s.trim()).join('\n'),
    );
    // d.vinci publication ids are positive integers; anything else gets no identity.
    const postingId = Number.isSafeInteger(j.id) && j.id > 0 ? String(j.id) : undefined;
    const requisitionId = coerceId(opening.reference);
    const workingTimes = Array.isArray(opening.workingTimes)
      ? opening.workingTimes.map((w) => w?.internalName).filter((v) => typeof v === 'string')
      : [];
    const postedAt = toEpochMs(j.startDate);
    const salary = parseDvinciSalary(opening.salaryRange);

    out.push({
      title,
      url,
      company: companyName,
      location,
      ...(locations.length ? { locations } : {}),
      ...(codes.length === 1 ? { country: codes[0] } : {}),
      ...(description ? { description } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(salary ? { salary } : {}),
      ...(typeof j.language === 'string' && j.language.trim() ? { language: j.language.trim() } : {}),
      ...(requisitionId ? { requisitionId } : {}),
      ...(postingId ? { listingIdentity: { ats_provider: 'dvinci', board_slug: host, posting_id: postingId } } : {}),
      // A posting offered "full or part time" lists both; that names no single type.
      ...(workingTimes.length === 1 ? employmentTypeField(workingTimes[0]) : {}),
      ...departmentTeamFields(opening.department, undefined),
    });
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'dvinci',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}${FEED_PATH}` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) {
      throw new Error(`dvinci: cannot derive the feed URL for ${entry?.name} — use an https <tenant>.dvinci-hr.com URL, or set provider: dvinci for a branded host`);
    }
    // redirect:'error' keeps the request on the resolved host (SSRF). The one
    // request is the whole board, so a transient 429/5xx is retried rather than
    // losing the board for the run.
    const json = await fetchJsonWithRetry(ctx, `${origin}${FEED_PATH}`,
      { redirect: 'error', maxBytes: DVINCI_MAX_BYTES, timeoutMs: DVINCI_TIMEOUT_MS });
    return parseDvinciResponse(json, entry.name, new URL(origin).hostname);
  },
};
