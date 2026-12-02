// @ts-check
// staffing_agency_filter (#8148): a user-configured list of staffing agencies,
// kept apart from data-static/aggregator-domains.txt on purpose.
//
// A staffing agency posts roles without naming the employer, so the scorer has
// nothing to evaluate. An aggregator reposts other boards' postings and is
// maintained by the project. An agency also hires for itself, so listing it as
// an aggregator would drop real jobs: the agency list is the user's, lives in
// portals.yml, and is empty unless they fill it in.
//
// Semantics (portals.yml):
//   staffing_agency_filter:
//     mode: flag            # flag (default) | skip
//     agencies: [Michael Page, Morgan McKinley]   # the posting's company, whole name
//     hosts: [michaelpage.com]                     # the posting URL's host, or a subdomain
//
//   - absent block: nothing changes, byte-identical to before the filter existed
//   - mode `flag` keeps the posting and adds the note "agency, employer unknown"
//     to its pipeline line; mode `skip` drops it and counts it on the summary
//   - `agencies` is an exact match on the company name after folding case,
//     accents and punctuation, never a substring: "Apex" does not match "Apex
//     Systems", and "Page" would not match "Michael Page". List each name the
//     agency posts under.
//   - `hosts` matches the URL's hostname or any subdomain of it
//   - a block that lists neither is a config error, so a typo cannot leave the
//     filter switched on and doing nothing
//
// One parser serves scan.mjs and validate-portals.mjs, so a block one accepts
// the other cannot reject (the employment_type_filter arrangement).

export const AGENCY_MODES = Object.freeze(['flag', 'skip']);
export const DEFAULT_AGENCY_MODE = 'flag';
/** The note a flagged posting carries in data/pipeline.md. */
export const AGENCY_FLAG_NOTE = 'agency, employer unknown';

const KNOWN_KEYS = ['mode', 'agencies', 'hosts'];

/**
 * Fold a company name for an exact comparison: lower case, accents removed,
 * every run of punctuation or whitespace one space.
 * @param {unknown} value
 * @returns {string}
 */
export function foldAgencyName(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * A host as the user wrote it ("michaelpage.com", "www.michaelpage.com",
 * "https://www.michaelpage.com/uk") reduced to a bare lower-case hostname, or ''
 * when nothing usable is left.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeHost(value) {
  let text = String(value ?? '').trim().toLowerCase();
  if (!text) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = `https://${text}`;
  try {
    const host = new URL(text).hostname.replace(/\.$/, '');
    return /^[a-z0-9.-]+$/.test(host) && host.includes('.') ? host : '';
  } catch {
    return '';
  }
}

/** @param {unknown} v */
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Parse and validate the `staffing_agency_filter` block.
 *
 * @param {unknown} block - portals.yml `staffing_agency_filter`.
 * @returns {{mode: 'flag'|'skip', agencies: Map<string, string>, hosts: string[]} | null}
 *   null when the block is absent (the filter is off).
 * @throws {Error} when the block is malformed.
 */
export function parseStaffingAgencyFilterConfig(block) {
  if (block === undefined || block === null) return null;
  if (!isPlainObject(block)) {
    throw new Error('staffing_agency_filter must be an object with `agencies` and/or `hosts` (and an optional `mode`)');
  }
  const obj = /** @type {Record<string, unknown>} */ (block);
  const unknown = Object.keys(obj).filter((k) => !KNOWN_KEYS.includes(k));
  if (unknown.length > 0) {
    throw new Error(`staffing_agency_filter has unknown key(s) ${unknown.map((k) => `"${k}"`).join(', ')} (expected ${KNOWN_KEYS.join(', ')})`);
  }

  let mode = DEFAULT_AGENCY_MODE;
  if (obj.mode !== undefined) {
    if (typeof obj.mode !== 'string' || !AGENCY_MODES.includes(obj.mode)) {
      throw new Error(`staffing_agency_filter.mode must be one of ${AGENCY_MODES.join(', ')}, got ${JSON.stringify(obj.mode)}`);
    }
    mode = obj.mode;
  }

  /** @type {Map<string, string>} folded name -> the name as written */
  const agencies = new Map();
  if (obj.agencies !== undefined) {
    if (!Array.isArray(obj.agencies)) throw new Error('staffing_agency_filter.agencies must be a list of company names');
    for (const entry of obj.agencies) {
      if (typeof entry !== 'string' || !foldAgencyName(entry)) {
        throw new Error(`staffing_agency_filter.agencies has an entry that is not a company name: ${JSON.stringify(entry)}`);
      }
      agencies.set(foldAgencyName(entry), entry.trim());
    }
  }

  /** @type {string[]} */
  const hosts = [];
  if (obj.hosts !== undefined) {
    if (!Array.isArray(obj.hosts)) throw new Error('staffing_agency_filter.hosts must be a list of hostnames');
    for (const entry of obj.hosts) {
      const host = normalizeHost(entry);
      if (!host) throw new Error(`staffing_agency_filter.hosts has an entry that is not a hostname: ${JSON.stringify(entry)}`);
      if (!hosts.includes(host)) hosts.push(host);
    }
  }

  if (agencies.size === 0 && hosts.length === 0) {
    throw new Error('staffing_agency_filter needs a non-empty `agencies` or `hosts` list: with neither it would switch on and match nothing');
  }
  return { mode: /** @type {'flag'|'skip'} */ (mode), agencies, hosts };
}

/**
 * @typedef {{mode: 'flag'|'skip', by: 'agency'|'host', value: string}} AgencyHit
 */

/**
 * Build the predicate. It returns the hit (what matched, and what to do about
 * it) or null for a posting that is not from a listed agency.
 *
 * @param {unknown} block - portals.yml `staffing_agency_filter`.
 * @returns {((job: {company?: unknown, url?: unknown}) => AgencyHit | null) & {mode: 'flag'|'skip'|null}}
 * @throws {Error} when the block is malformed.
 */
export function buildStaffingAgencyFilter(block) {
  const cfg = parseStaffingAgencyFilterConfig(block);
  if (!cfg) return Object.assign(() => null, { mode: null });
  const { mode, agencies, hosts } = cfg;
  const check = (/** @type {{company?: unknown, url?: unknown}} */ job) => {
    const name = agencies.get(foldAgencyName(job?.company));
    if (name !== undefined) return { mode, by: /** @type {const} */ ('agency'), value: name };
    if (hosts.length > 0 && typeof job?.url === 'string') {
      let host = '';
      try { host = new URL(job.url).hostname.toLowerCase().replace(/\.$/, ''); } catch { /* not a URL: no host match */ }
      const hit = host && hosts.find((h) => host === h || host.endsWith(`.${h}`));
      if (hit) return { mode, by: /** @type {const} */ ('host'), value: hit };
    }
    return null;
  };
  return Object.assign(check, { mode });
}
