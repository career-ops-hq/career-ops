// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// iCIMS provider — scrapes the public hosted-portal search pages.
// Auto-detects from careers_url on any `*.icims.com` https host
// (canonical form: `https://careers-<tenant>.icims.com/jobs/search?ss=1`).
//
// iCIMS list pages carry title/location/URL but no dates. Posted and close
// dates live on the job detail page's JSON-LD (`datePosted`, `validThrough`).
// The provider therefore returns undated jobs plus an `enrichDate(job, ctx)`
// hook — scan-ats-full.mjs calls it only for jobs that already passed the
// cheap title/location filters, so a 10k-tenant sweep pays detail-page
// requests for real candidates only, never for noise.

import { countryCodesOfPlaces, countryNameFromIso } from './_country.mjs';
import { BROWSER_LIKE_USER_AGENT, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { closesAtIso } from '../lib/posting-close.mjs';
import { resolvePageBound } from './_page-bound.mjs';

// ~20 postings/page → 30 pages covers 600 postings; tenants bigger than that
// are rare on iCIMS and a reverse scan only needs the fresh slice anyway.
// Also the absolute ceiling: an entry asking for more still reads 30 pages, as
// it always did, because providers/ADDING_A_PROVIDER.md asks every provider for
// a ceiling and a five-thousand-page walk would be a crawl.
const ICIMS_MAX_PAGES = 30;
// Same per-tenant courtesy delay as workday.mjs — only multi-page tenants pay it.
const INTER_PAGE_DELAY_MS = 250;

// iCIMS serves 200 directly to a browser-like UA (verified live); the default
// career-ops UA risks WAF interstitials, same as workday/glints.
const HEADERS = {
  'user-agent': BROWSER_LIKE_USER_AGENT,
  'accept-language': 'en-US,en;q=0.9',
};

function resolveOrigin(entry) {
  // entry.api takes precedence over careers_url (mirrors greenhouse/ashby).
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw) continue;
    let parsed;
    try { parsed = new URL(raw); } catch { continue; }
    if (parsed.protocol !== 'https:') continue;
    if (!parsed.hostname.endsWith('.icims.com')) continue;
    return parsed.origin;
  }
  return null;
}

// in_iframe=1 selects the lighter portal-only markup; pr is the 0-based page.
const searchUrl = (origin, page) => `${origin}/jobs/search?ss=1&pr=${page}&in_iframe=1`;

/**
 * Parse one iCIMS search-results page. Exported for unit tests.
 *
 * Postings are `<li class="iCIMS_JobCardItem">` cards: posting URL in an
 * `iCIMS_Anchor` href (`/jobs/{id}/{title-slug}/job`, query stripped), title
 * in the anchor's `<h3>`, location in the span following a `field-label`
 * whose text starts with the word Location ("Location", "Location : Country").
 * Cards whose href resolves off-origin are
 * dropped (defense in depth —
 * a portal page should never link a posting on another host).
 *
 * @param {string} html
 * @param {string} origin   e.g. "https://careers-acme.icims.com"
 * @param {string} companyName
 * @returns {Array<{title: string, url: string, company: string, location: string}>}
 */
export function parseIcimsSearchPage(html, origin, companyName) {
  const jobs = [];
  const cards = String(html).split('iCIMS_JobCardItem').slice(1);
  for (const card of cards) {
    const href = card.match(/href="([^"]*\/jobs\/\d+\/[^"/]+\/job[^"]*)"/);
    if (!href) continue;
    let parsed;
    // Resolve against the portal origin so a documented *relative* posting href
    // (/jobs/{id}/{slug}/job) isn't silently dropped — some tenants emit those,
    // and dropping them all would make fetch() return zero jobs with no error.
    // The origin check below still rejects any link that resolves off-host.
    try { parsed = new URL(decodeEntities(href[1]), origin); } catch { continue; }
    if (parsed.origin !== origin) continue;
    // Match the tags with attributes allowed: tenants theme their portals, and a
    // themed <h3 class="..."> under a bare-tag-only regex would drop the card
    // silently — zero jobs, no error, indistinguishable from an empty board.
    const title = card.match(/<h3\b[^>]*>\s*([\s\S]*?)<\/h3>/);
    if (!title || !title[1].trim()) continue;
    // `field-label` is one token in a themed class list, not reliably the last
    // one, so anchoring on the literal `field-label">` read an empty location
    // off any tenant that appended a class.
    // The lookarounds keep `field-label` a whole token, so a longer hyphenated
    // class like `field-label-inline` still doesn't count as a match.
    // The label text has to start with the word Location. Tenants suffix it
    // ("Location : Country", "Location : City") and put the value in the next
    // span. Requiring the span to contain only "Location" left those boards
    // blank. "Locations" does not match: the word boundary stops it.
    const location = card.match(/<span\b[^>]*class=["'][^"']*(?<![\w-])field-label(?![\w-])[^"']*["'][^>]*>\s*Location\b[^<]*<\/span>\s*<span\b[^>]*>\s*([\s\S]*?)<\/span>/);
    jobs.push({
      title: decodeEntities(title[1].replace(/\s+/g, ' ').trim()),
      url: `${parsed.origin}${parsed.pathname}`,
      company: companyName,
      location: location ? decodeEntities(location[1].replace(/\s+/g, ' ').trim()) : '',
      // no postedAt — iCIMS list pages have no date; see enrichDate.
    });
  }
  return jobs;
}

// A first-page 3xx from an iCIMS host comes in three shapes (sampled
// 2026-12-08 against the 578 boards a full directory sweep reported as a bare
// "fetch failed"):
//   - another https *.icims.com host, same /jobs/search path (about half): the
//     tenant moved (careers-acme -> uscareers-acme, careers-ads-pipe ->
//     careers-adspipe). The board is live on the new host.
//   - the same host's /icims2/servlet/icims2 login root (the bare-host
//     fallback of nearly every dead tenant): no public board there.
//   - a host off iCIMS (the employer's own site, Workday): the board left iCIMS.
// Only the first shape is followed, for one hop, and only onto https
// *.icims.com: the same gate resolveOrigin() puts on every host this provider
// requests. The other two are reported as a first-page 404, so fetch() tries
// the next host and dead-board tracking can retire a tenant that is gone.
// Before, all three surfaced as a refused redirect with no status: the moved
// boards were never scanned, and the dead ones were never retired.
const MAX_MOVED_HOPS = 1;

/**
 * Where a first-page redirect leads: a moved tenant's new origin, or null when
 * the redirect means there is no board on this host. Exported for unit tests.
 *
 * @param {string} origin   The host that answered the 3xx.
 * @param {string | null | undefined} location   Its Location header.
 * @returns {string | null}
 */
export function movedIcimsOrigin(origin, location) {
  if (typeof location !== 'string' || !location) return null;
  let to;
  try { to = new URL(location, origin); } catch { return null; }
  if (to.protocol !== 'https:' || !to.hostname.endsWith('.icims.com')) return null;
  if (to.origin === origin || !to.pathname.startsWith('/jobs')) return null;
  return to.origin;
}

/**
 * Walk one host's search pages for `entry`. Split out of fetch() so a
 * fallback host runs exactly the same pagination and truncation rules.
 */
async function fetchPortal(origin, entry, ctx, hops = 0) {
  const all = [];
  // The entry's own max_pages and a caller's bound both narrow the walk, and
  // the constant is both the default and the ceiling: neither can widen it.
  const maxPages = resolvePageBound(entry, ctx, { defaultMax: ICIMS_MAX_PAGES, cap: ICIMS_MAX_PAGES });
  let prevFirstUrl = null;
  // Distinguishes "walked the whole board" from "stopped at the page cap".
  // Exhausting the cap silently would drop every later posting and look
  // identical to a complete board — the same failure mode the Workday
  // truncation tag exists to prevent.
  let reachedEnd = false;
  for (let pageNum = 0; pageNum < maxPages; pageNum++) {
    if (pageNum > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
    let html;
    try {
      // redirect:'manual' on the first page only: it never follows, like
      // 'error', but a 3xx arrives with err.status and err.location, so a
      // moved tenant can be told apart from a missing one (see
      // movedIcimsOrigin). A later page has already proved the board exists.
      html = await ctx.fetchText(searchUrl(origin, pageNum), { headers: HEADERS, redirect: pageNum === 0 ? 'manual' : 'error' });
    } catch (err) {
      const status = /** @type {any} */ (err)?.status;
      if (pageNum === 0 && typeof status === 'number' && status >= 300 && status < 400) {
        const location = /** @type {any} */ (err).location;
        const moved = movedIcimsOrigin(origin, location);
        if (moved && hops < MAX_MOVED_HOPS) return fetchPortal(moved, entry, ctx, hops + 1);
        // Another move past the cap: the board may well be live further on, so
        // no status. A 404 here would count as a dead-board miss.
        if (moved) throw new Error(`icims: more than ${MAX_MOVED_HOPS} moved-host redirect (${status} -> ${location}) — board not checked`);
        const absent = /** @type {Error & { status?: number, firstPage?: boolean, location?: string }} */ (
          new Error(`icims: first page redirected (${status} -> ${location || 'no Location'}) — no board on ${new URL(origin).hostname}`));
        absent.status = 404;
        absent.firstPage = true;
        absent.location = location;
        throw absent;
      }
      // Only a first-page failure says anything about whether this host
      // has a board at all; fetch() uses the mark to decide on a fallback.
      // Later pages are marked too, explicitly false: an error with no mark
      // is what every other provider throws, and dead-board tracking has to
      // tell "this board had already answered" apart from that.
      if (err && typeof err === 'object') err.firstPage = pageNum === 0;
      throw err;
    }
    const pageJobs = parseIcimsSearchPage(html, origin, entry.name);
    if (pageJobs.length === 0) { reachedEnd = true; break; } // past the last page
    // Some tenants serve the last real page again for an out-of-range pr
    // instead of an empty one — a repeated first URL means we're looping.
    if (pageJobs[0].url === prevFirstUrl) { reachedEnd = true; break; }
    prevFirstUrl = pageJobs[0].url;
    all.push(...pageJobs);
  }
  if (!reachedEnd) all.icimsTruncated = true;
  return all;
}

/** @type {Provider} */
export default {
  id: 'icims',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: searchUrl(origin, 0) } : null;
  },

  /**
   * Walk a tenant's search pages. An entry may carry `fallback_urls`: other
   * hosts the same tenant could be served from (scan-ats-full.mjs builds them,
   * because the public dataset stores some tenants bare and some as a full
   * portal subdomain). A fallback is tried only when the previous host answers
   * 404 on its FIRST page, the one response that means "no board here". Any
   * other failure (throttle, timeout, DNS, a later-page 404) is rethrown as-is.
   * A first-page throttle or timeout carries its own status, which dead-board
   * tracking reads as "unknown". A later-page failure carries `firstPage:
   * false`, which is how tracking knows the board had already answered and
   * does not count a later-page 404 as a miss (recordBoardFailure()).
   */
  async fetch(entry, ctx) {
    const primary = resolveOrigin(entry);
    if (!primary) throw new Error(`icims: cannot derive portal origin for ${entry.name}`);
    const origins = [primary];
    for (const raw of Array.isArray(entry.fallback_urls) ? entry.fallback_urls : []) {
      // Same https + *.icims.com gate as the primary: a fallback can never
      // point the scanner at another host.
      const origin = resolveOrigin({ careers_url: raw });
      if (origin && !origins.includes(origin)) origins.push(origin);
    }
    let notFound;
    for (const origin of origins) {
      try {
        return await fetchPortal(origin, entry, ctx);
      } catch (err) {
        if (err?.status !== 404 || !err.firstPage) throw err;
        notFound = err;
      }
    }
    throw notFound;
  },

  /**
   * Fill in job.postedAt from the posting's detail page (JSON-LD JobPosting
   * `datePosted`) — the list pages carry no date at all. A real `validThrough`
   * on that same node becomes job.closesAt. Any failure leaves the job
   * undated; the caller's undated policy then applies as usual.
   *
   * The same detail page also carries `jobLocation.address`, so an empty
   * list-page location is filled here too. Several tenants render the search
   * card without a location span at all; the empty string that produced then
   * passes location_filter (an empty location can't match a block term), so a
   * US-only board reaches the results with no country attached and the reader
   * has to look each posting up by hand. Measured 2026-08-13: all six iCIMS
   * matches in a 1,000-company sweep were US postings that arrived this way.
   */
  async enrichDate(job, ctx) {
    const sep = job.url.includes('?') ? '&' : '?';
    const html = await ctx.fetchText(`${job.url}${sep}in_iframe=1`, { headers: HEADERS, redirect: 'error' });
    const nodes = [];
    // `type` is not reliably the first attribute: a tenant running CSP emits a
    // nonce on every inline script. Requiring it first found no date at all,
    // leaving every posting on that board undated — the undated policy then
    // drops them and a working board looks identical to an empty one.
    for (const [, raw] of String(html).matchAll(/<script\b[^>]*(?<![\w-])type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      let data;
      try { data = JSON.parse(raw); } catch { continue; }
      // Flatten the JSON-LD shapes iCIMS / schema.org emit: a bare JobPosting
      // object, an array of nodes, or a graph document ({"@graph":[...]}).
      if (Array.isArray(data)) nodes.push(...data);
      else if (Array.isArray(data?.['@graph'])) nodes.push(...data['@graph']);
      else nodes.push(data);
    }
    const ts = Date.parse(pickDatePosted(nodes) || '');
    if (!Number.isNaN(ts)) job.postedAt = ts;
    const closesAt = pickClosesAt(nodes);
    if (closesAt) job.closesAt = closesAt;
    if (!String(job.location || '').trim() || /^n\/?a$/i.test(String(job.location).trim())) {
      const { location, countries } = pickLocation(nodes);
      if (location) {
        job.location = location;
        job.locationCountryCodes = locationCountryCodes(countries);
      }
    }
  },

  // For a place whose page is not at hand: scan.mjs remembers it, the refilter reads it from a row.
  locationCountryCodes,
};

// ISO codes of the countries that end each place of a text: "Berlin, BE, DE; Austin, TX, United States".
// Not CA: Canada is spelled out below, so a CA entry only matches California.
// Not GE: "Georgia" is the US state.
function locationCountryCodes(location) {
  const countries = String(location ?? '').split(';').map(place => place.split(',').at(-1).trim());
  return countryCodesOfPlaces(countries.map(c => (/^[A-Z]{2,3}$/.test(c) && countryNameFromIso(c)) || c).join(';'))
    .filter(code => code !== 'CA' && code !== 'GE');
}

const COUNTRY_NAMES = { US: 'United States', CA: 'Canada' };

// From flattened JSON-LD nodes, build "Locality, Region, Country" out of each
// jobLocation entry (across all JobPosting nodes) that yields any usable parts,
// joined with "; ": a posting open in Toronto and Austin has to pass a US filter
// whichever comes first. Some tenants emit an all-UNAVAILABLE entry ahead of the
// real address. Partial addresses are kept: the country alone is already enough
// for location_filter to decide. iCIMS emits ISO country codes. They stay in the
// text, except US and CA, and `countries` gives them to the filter on their own,
// because "DE" in a text may be Delaware. It never holds a region or a city.
function pickLocation(nodes) {
  const found = new Set();
  const countries = new Set();
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || !node.jobLocation) continue;
    const places = Array.isArray(node.jobLocation) ? node.jobLocation : [node.jobLocation];
    for (const place of places) {
      const addr = place?.address;
      if (!addr || typeof addr !== 'object') continue;
      const clean = v => {
        const s = String(v ?? '').trim();
        // iCIMS writes the literal string UNAVAILABLE into fields it has no value
        // for, so an unchecked join yields "UNAVAILABLE, MD, United States".
        return !s || /^unavailable$/i.test(s) ? '' : s;
      };
      const country = clean(addr.addressCountry);
      const code = countryNameFromIso(country) ? country.toUpperCase() : country;
      if (code) countries.add(code);
      const parts = [
        clean(addr.addressLocality),
        clean(addr.addressRegion),
        COUNTRY_NAMES[code] || code,
      ].filter(Boolean);
      if (parts.length) found.add(parts.join(', '));
    }
  }
  return { location: [...found].join('; '), countries: [...countries].join('; ') };
}

function jobPostingType(node) {
  const type = node?.['@type'];
  return type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'));
}

function datedPostingNode(nodes) {
  let fallback = null;
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || !node.datePosted) continue;
    if (jobPostingType(node)) return node;
    if (fallback == null) fallback = node;
  }
  return fallback;
}

function pickDatePosted(nodes) {
  const node = datedPostingNode(nodes);
  return node ? node.datePosted : null;
}

function pickClosesAt(nodes) {
  const posted = datedPostingNode(nodes);
  if (posted) return closesAtIso(posted) || '';
  let fallback = '';
  let sawTyped = false;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const day = closesAtIso(node);
    if (jobPostingType(node)) {
      sawTyped = true;
      if (day) return day;
      continue;
    }
    if (!fallback && day) fallback = day;
  }
  return sawTyped ? '' : fallback;
}
