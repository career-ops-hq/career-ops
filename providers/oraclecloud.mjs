// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Oracle Recruiting Cloud (ORC) / Fusion Candidate Experience provider — hits
// the public recruitingCEJobRequisitions REST API (zero-auth, GET). Large
// employers (JPMorgan Chase, Oracle, BNY Mellon, American Express, Honeywell, …)
// run their careers site on ORC.
//
// Host patterns (per-tenant, dynamic):
//   <tenant>.fa.oraclecloud.com
//   <tenant>.fa.<region>.oraclecloud.com   (e.g. us2)
//   <tenant>.fa.ocs.oraclecloud.com
//   ...and the same three shapes on the numbered apex `oraclecloud<NN>.com`
//   that Oracle issues to newer tenants (observed live: a Fusion board on
//   `<tenant>.fa.ocs.oraclecloud26.com` whose unnumbered `oraclecloud.com`
//   sibling host does not resolve at all).
//
// The numeric suffix is BOUNDED (1-99), not open-ended: this regex exists to
// PIN the host before every fetch, so it enumerates a finite apex family and
// never degrades into `oraclecloud<anything>.com`.
//
// Branded hosts: an employer that serves ORC only on its own domain (Dell:
// enterpriseplatform.dell.com, behind a CDN, with no *.oraclecloud.com pod host
// discoverable) is reached by naming that ONE host in `oracle_host:` on the
// entry. It is compared exactly, never as a pattern, like eightfold_host in
// providers/eightfold.mjs.
//
// Career page URL:
//   https://<host>/hcmUI/CandidateExperience/<lang>/sites/<siteNumber>/jobs
//   siteNumber is the segment after `sites/` (usually CX_1, CX_1002, …; default CX_1).
//
// JSON API (GET, zero-auth, no token/cookie):
//   https://<host>/hcmRestApi/resources/latest/recruitingCEJobRequisitions
//   ?onlyData=true
//   &expand=requisitionList.workLocation,requisitionList.secondaryLocations
//   &finder=findReqs;siteNumber=<site>,facetsList=...,limit=<n>,sortBy=POSTING_DATES_DESC,offset=<n>
//   &limit=<n>&offset=<n>   (set in BOTH finder and top-level — some tenants only honor one)
//   Optional: locationId=<numericId> (some tenants, e.g. BNY/Amex, need it to scope results).
//   The `expand` is REQUIRED: without it the API returns TotalJobsCount but an
//   empty/absent requisitionList (verified live against JPMC).
//   Response: items[0].requisitionList[] (jobs), items[0].TotalJobsCount (total),
//   top-level hasMore. Per item: Id, Title, PostedDate, PrimaryLocation,
//   WorkplaceTypeCode, ShortDescriptionStr, and (sometimes) ExternalURL. The
//   expand adds workLocation[] (the primary place's address parts) and
//   secondaryLocations[] (one { Name, CountryCode, ... } for each place the
//   requisition is open in besides PrimaryLocation).
//
// Known limitation: some tenants front the API with a WAF (e.g. Imperva) that
// 403s datacenter/cloud egress IPs. That's an environment/IP issue, not a
// provider bug — the same request succeeds from a residential IP. A browser-like
// User-Agent is sent to reduce (not eliminate) WAF friction.

import { decodeEntities } from './_html-entities.mjs';
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { isWorkModelOnly } from './greenhouse.mjs';
import { paginate, reportWalks, fieldId } from './_paginate.mjs';

// `oraclecloud(?:[1-9][0-9]?)?` = oraclecloud.com plus oraclecloud1.com …
// oraclecloud99.com. No leading zero, at most two digits — a bounded family,
// so this stays a host pin and never becomes a wildcard apex match.
const ORACLE_HOST_RE = /^[a-z0-9-]+\.fa\.(?:[a-z0-9-]+\.)?(?:ocs\.)?oraclecloud(?:[1-9][0-9]?)?\.com$/i;

const PAGE_SIZE = 200;
const RETRY_POLICY = { retries: 3 };
const INTER_PAGE_DELAY_MS = 250;  // WAF-aware spacing between same-host pages

// facetsList is a fixed constant on the finder; %3B is the encoded ';' separator.
const FACETS_LIST = 'LOCATIONS%3BWORK_LOCATIONS%3BWORKPLACE_TYPES%3BTITLES%3BCATEGORIES%3BORGANIZATIONS%3BPOSTING_DATES%3BFLEX_FIELDS';

// A bare DNS name, same shape as providers/eightfold.mjs's BRANDED_HOST_RE.
const BRANDED_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The entry's opt-in branded ORC host (`oracle_host`), lowercased, or null.
 *
 * Some employers serve Oracle Recruiting Cloud only on their own domain behind
 * a CDN, with the *.oraclecloud.com pod host undiscoverable (Dell: jobs.dell.com
 * -> enterpriseplatform.dell.com, Akamai DNS, a *.dell.com-only certificate, no
 * pod host in the page). The CE REST API answers there unchanged. Mirrors
 * upstream's `eightfold_host` (providers/eightfold.mjs): the pin stays exact —
 * only the one host the entry names is trusted, never a pattern.
 *
 * @param {any} entry
 * @returns {string|null}
 */
export function brandedOracleHost(entry) {
  const raw = entry?.oracle_host;
  if (typeof raw !== 'string') return null;
  const host = raw.trim().toLowerCase();
  return host.length <= 253 && BRANDED_HOST_RE.test(host) ? host : null;
}

/** @param {string} hostname @param {string|null} branded */
function isTrustedOracleHost(hostname, branded) {
  return ORACLE_HOST_RE.test(hostname) || (branded !== null && hostname.toLowerCase() === branded);
}

/** @param {string} url @param {string|null} [branded] */
function assertOracleUrl(url, branded = null) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`oraclecloud: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`oraclecloud: URL must use HTTPS: ${url}`);
  if (parsed.username || parsed.password || parsed.port) {
    throw new Error(`oraclecloud: URL must not specify credentials or a custom port: ${url}`);
  }
  if (!isTrustedOracleHost(parsed.hostname, branded)) {
    throw new Error(`oraclecloud: untrusted hostname "${parsed.hostname}" — must match *.fa[.<region>][.ocs].oraclecloud[1-99].com or the entry's oracle_host`);
  }
  return url;
}

// NaN-safe Date.parse — `|| undefined` would also coerce a valid epoch 0.
// (copied from greenhouse.mjs)
function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Resolve ORC coordinates from a portal entry. `entry.api` takes precedence
 * over `entry.careers_url` (mirrors greenhouse/ashby/smartrecruiters) so a
 * branded careers page can stay as careers_url while the ORC host/site is
 * pinned via api:. Honors optional `entry.siteNumber` / `entry.locationId`.
 *
 * @param {import('./_types.js').PortalEntry & {siteNumber?:string, locationId?:string|number}} entry
 * @returns {{host:string, lang:string, siteNumber:string, locationId:(string|null)}|null}
 */
export function resolveSite(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const branded = brandedOracleHost(entry);
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:') continue;
    if (parsed.username || parsed.password || parsed.port) continue;
    if (!isTrustedOracleHost(parsed.hostname, branded)) continue;

    const segs = parsed.pathname.split('/').filter(Boolean);
    // Path shape: /hcmUI/CandidateExperience/<lang>/sites/<siteNumber>/...
    const ceIdx = segs.findIndex((s) => s === 'CandidateExperience');
    const lang = ceIdx !== -1 && segs[ceIdx + 1] ? segs[ceIdx + 1] : 'en';
    const sitesIdx = segs.indexOf('sites');
    const siteFromUrl = sitesIdx !== -1 && segs[sitesIdx + 1] ? segs[sitesIdx + 1] : null;

    const cleanFinderVal = (v) => (typeof v === 'string' && v.trim() && !/[,;?#\s]/.test(v.trim()) ? v.trim() : null);
    const overrideSite = cleanFinderVal(entry.siteNumber);
    const siteNumber = overrideSite || siteFromUrl || 'CX_1';
    const rawLocId = entry.locationId != null ? String(entry.locationId).trim() : '';
    const locationId = rawLocId && !/[,;?#\s]/.test(rawLocId) ? rawLocId : null;

    return { host: parsed.hostname.toLowerCase(), lang, siteNumber, locationId };
  }
  return null;
}

/**
 * Build the requisitions API URL. Params are set in BOTH the finder segment
 * and top-level (some tenants only honor one). facetsList uses %3B-encoded ';'.
 *
 * @param {{host:string, siteNumber:string, locationId?:(string|null)}} site
 * @param {number} offset
 * @param {number} limit
 */
export function buildApiUrl(site, offset = 0, limit = PAGE_SIZE) {
  // Finder grammar: `findReqs;key=val,key=val,...` — a ';' after the finder
  // name, then comma-separated key/value pairs. (A comma after findReqs 400s.)
  const finderParams = [
    `siteNumber=${site.siteNumber}`,
    `facetsList=${FACETS_LIST}`,
    `limit=${limit}`,
    'sortBy=POSTING_DATES_DESC',
    `offset=${offset}`,
  ];
  if (site.locationId) finderParams.push(`locationId=${site.locationId}`);
  const finder = `findReqs;${finderParams.join(',')}`;
  const expand = 'requisitionList.workLocation,requisitionList.secondaryLocations';
  return `https://${site.host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions`
    + `?onlyData=true`
    + `&expand=${encodeURIComponent(expand)}`
    + `&finder=${finder}`
    + `&limit=${limit}&offset=${offset}`;
}

/**
 * Build the public posting URL for a requisition Id.
 * @param {{host:string, lang:string, siteNumber:string}} site
 * @param {string} id
 */
export function buildJobUrl(site, id) {
  const seg = safeEncodeURIComponent(id);
  if (seg === null) return '';
  return `https://${site.host}/hcmUI/CandidateExperience/${site.lang}/sites/${site.siteNumber}/job/${seg}`;
}

/**
 * Every place a requisition is open in, each once, in the API's order:
 * PrimaryLocation (else built from the expanded workLocation object), then
 * the Name of each expanded secondaryLocations entry, which is where a
 * multi-location requisition lists its other places. No work-model hint.
 * @param {any} req
 * @returns {string[]}
 */
function resolvePlaces(req) {
  let primary = typeof req.PrimaryLocation === 'string' ? req.PrimaryLocation.trim() : '';
  if (!primary && Array.isArray(req.workLocation) && req.workLocation.length) {
    const wl = req.workLocation[0] || {};
    primary = [wl.TownOrCity, wl.Region, wl.Country]
      .map((v) => (typeof v === 'string' ? v.trim() : ''))
      .filter(Boolean)
      .join(', ');
  }
  const places = primary ? [primary] : [];
  for (const loc of Array.isArray(req.secondaryLocations) ? req.secondaryLocations : []) {
    const name = typeof loc?.Name === 'string' ? loc.Name.trim() : '';
    if (name && !places.includes(name)) places.push(name);
  }
  return places;
}

/**
 * Assemble a location string for a requisition: its places joined with " · ",
 * the separator providers share for a multi-place posting, then a
 * remote/hybrid hint from WorkplaceTypeCode. Returns "" when nothing is
 * available.
 * @param {any} req
 * @param {string[]} places - from resolvePlaces(req)
 */
function assembleLocation(req, places) {
  const wt = req.WorkplaceTypeCode;
  const remoteHint = wt === 'ORA_REMOTE' ? 'Remote' : wt === 'ORA_HYBRID' ? 'Hybrid' : '';
  return [...places, remoteHint].filter(Boolean).join(' · ');
}

/**
 * Pure normalizer for an ORC requisitions response. Exported for unit tests.
 * Reads items[0].requisitionList[], maps each to the Job shape, drops rows with
 * no resolvable URL. Returns [] for null / {} / non-array / {items:null}.
 *
 * @param {any} json
 * @param {{host:string, lang:string, siteNumber:string}} site
 * @param {string} companyName
 * @returns {Array<{title:string, url:string, company:string, location:string, locations?:string[], description?:string, postedAt?:number}>}
 */
export function parseOracleResponse(json, site, companyName) {
  const item = Array.isArray(json?.items) ? json.items[0] : null;
  const list = item && Array.isArray(item.requisitionList) ? item.requisitionList : null;
  if (!list) return [];
  const out = [];
  for (const req of list) {
    if (!req || typeof req !== 'object') continue;
    const rawId = req.Id != null && String(req.Id).trim()
      ? String(req.Id).trim()
      : (req.RequisitionNumber != null && String(req.RequisitionNumber).trim() ? String(req.RequisitionNumber).trim() : '');
    let externalUrl = '';
    if (typeof req.ExternalURL === 'string' && req.ExternalURL.trim()) {
      try {
        const parsedExt = new URL(req.ExternalURL.trim());
        if (parsedExt.protocol === 'https:' && !parsedExt.username && !parsedExt.password && !parsedExt.port) {
          externalUrl = parsedExt.href;
        }
      } catch {
        // Malformed or unsafe ExternalURL falls back to the canonical job URL below.
      }
    }
    const url = externalUrl || (rawId ? buildJobUrl(site, rawId) : '');
    if (!url) continue; // dedup key — drop rows we can't link to
    const places = resolvePlaces(req);
    // Job.locations holds places only, so a work-model name ("Remote") stays
    // in the location string but not in the list, as ashby/lever do.
    const locations = places.filter((p) => !isWorkModelOnly(p));
    const job = {
      title: typeof req.Title === 'string' ? req.Title : '',
      url,
      company: companyName,
      location: assembleLocation(req, places),
      ...(locations.length > 0 ? { locations } : {}),
    };
    if (typeof req.ShortDescriptionStr === 'string' && req.ShortDescriptionStr.trim()) {
      job.description = decodeEntities(req.ShortDescriptionStr);
    }
    const postedAt = toEpochMs(req.PostedDate);
    if (postedAt !== undefined) job.postedAt = postedAt;
    out.push(job);
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'oraclecloud',

  detect(entry) {
    try {
      const site = resolveSite(entry);
      return site ? { url: buildApiUrl(site, 0, PAGE_SIZE) } : null;
    } catch {
      return null;
    }
  },

  async fetch(entry, ctx) {
    const site = resolveSite(entry);
    if (!site) throw new Error(`oraclecloud: cannot derive API URL for ${entry?.name}`);

    // One walk to the board's proven end (providers/_paginate.mjs). There is
    // no page cap: a fixed 25 pages read 5000 of JPMorgan's 7118 postings, and
    // the 100-page ceiling that replaced it only moved the cliff. A health
    // probe (ctx.maxPages) is a silent bound the helper applies; an entry's
    // max_pages / max_jobs is an explicit sample, reported as a partial read.
    // Whether any page of this walk has reported a total: once one has, a
    // short page is never the end (see below), even on a page that omits it.
    let countsReported = false;
    const walk = await paginate(ctx, entry, {
      start: 0,
      idOf: (job) => job.url,
      // Progress is judged on the raw rows, so a row the parser drops (no
      // URL) neither ends the walk nor reads as "no new ids".
      rowId: (/** @type {any} */ req) => fieldId(req, 'Id', 'RequisitionNumber'),
      delayMs: INTER_PAGE_DELAY_MS,
      fetchPage: async (offset) => {
        const apiUrl = buildApiUrl(site, offset, PAGE_SIZE);
        assertOracleUrl(apiUrl, brandedOracleHost(entry)); // SSRF guard before every fetch

        const json = await fetchJsonWithRetry(ctx, apiUrl, {
          redirect: 'error',
          headers: { 'User-Agent': BROWSER_LIKE_USER_AGENT, Accept: 'application/json' },
        }, RETRY_POLICY);

        // The envelope: `items: []` is the documented empty result; an
        // `items[0]` without a `requisitionList` array, or no `items` array at
        // all, is a changed or broken response — a failed page, never the end.
        if (!Array.isArray(json?.items)) return { rows: null, items: [] };
        const item = json.items[0];
        if (item === undefined) return { rows: [], items: [] };
        if (!item || typeof item !== 'object' || !Array.isArray(item.requisitionList)) return { rows: null, items: [] };
        const list = item.requisitionList;
        const items = parseOracleResponse(json, site, entry?.name);
        const total = Number.isFinite(item.TotalJobsCount) && item.TotalJobsCount >= 0 ? item.TotalJobsCount : null;
        if (total !== null) countsReported = true;

        // End of the board. NOTE: `hasMore` is unreliable on some tenants (e.g.
        // JPMC returns hasMore:false on EVERY page even with 7000+ jobs), so it
        // is NOT used — trusting it ended the scan after one page.
        //
        // An empty page is always the end (the helper's 'empty' rule). A SHORT
        // page is not, on a tenant that reports a total: ORC serves fewer rows
        // than the limit mid-list (American Express reports TotalJobsCount 454
        // and serves 200, 199, 54 — one row is filtered server-side), and
        // treating that 199 as the end dropped the last 54 postings, 12% of the
        // board. "The API may return fewer results than the number requested …
        // even if not at the end of the collection" (Google AIP-158). So such a
        // walk reads on until the empty page past the end; the total is never
        // an end rule (a stale or clamped count must not decide the board's
        // size). A short page ends the walk only when no page of this walk has
        // reported a total, where it is the only signal the source gives.
        //
        // The next offset steps by PAGE_SIZE, the window asked for, not by the
        // rows served: a server-filtered row still occupies its slot.
        const lastPage = !countsReported && list.length < PAGE_SIZE;
        return { rows: list, items, total, next: lastPage ? null : offset + PAGE_SIZE };
      },
    });
    const all = reportWalks(walk.items, 'oraclecloud', entry?.name, [walk.truncated]);
    // Same tag workday.mjs / eightfold.mjs put on a cut-short board, so a
    // caller that reads the legacy tag can still tell.
    if (walk.truncated) /** @type {any} */ (all).oraclecloudTruncated = true;
    return all;
  },
};
