// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { decodeEntities } from './_html-entities.mjs';
import { isClassicCareerUrl } from './successfactors-classic.mjs';
import { countryNameFromIso, hasWholeWord } from './_country.mjs';
import { boardTruncation, markTruncated } from '../lib/board-truncation.mjs';
import { fetchTextWithRetry } from './_http.mjs';

// SAP SuccessFactors provider — Recruiting Marketing (RMK, ex-jobs2web) career
// sites (Career Site Builder's branded job boards). These are the portals big
// German industrials run at their own domains (jobs.zf.com, jobs.schaeffler.com,
// jobs.hensoldt.net, jobs.sap.com, …) — all served by the same SF RMK backend.
//
// The RMK backend exposes a public, no-auth job-list fragment endpoint:
//   GET {origin}/tile-search-results/?startrow={N}
// It returns an HTML fragment (not JSON) of <li class="job-tile job-id-{id}">
// blocks, each carrying data-url (job path), the title link, and — when the
// tenant configures them — rendered location fields. We parse those out; the
// scanner contract only needs {title, url, company, location, postedAt}.
//
// Pagination: startrow is a plain row offset, and page size is tenant-specific
// (Schaeffler serves 100/page, most others 25). We never assume a page size —
// each loop advances startrow by the number of tiles actually returned, and a
// per-id dedup set guards against overlap or a server that ignores the offset.
//
// Without a `locale` param the endpoint lists only the tenant's default-locale
// postings, so every locale the site advertises is read as well (see fetchRmk).
//
// Detection: branded RMK hosts (jobs.zf.com) contain no "successfactors" string,
// so detect() only auto-claims literal *.successfactors.eu/.com and jobs2web
// URLs, plus <tenant>.jobs.hr.cloud.sap, the host of SAP-hosted RMK sites.
// The branded portals are wired up with an explicit `provider:
// successfactors` in portals.yml (which bypasses detect()); `api:` may override
// careers_url when the public careers_url isn't the RMK origin.
//
// RMK carries no posting date in the list fragment, so postedAt is always
// omitted (consumers treat an absent date as "unknown", never as stale).
//
// ── CSB (Career Site Builder) variant ────────────────────────────────────────
// Newer SF tenants run the Career Site Builder "unified" search (jobs2web's
// searchResultsUnify.js). Their /tile-search-results/ endpoint returns only a
// 16-byte empty <!DOCTYPE html> shell — the jobs are loaded client-side from a
// JSON API instead:
//   POST {origin}/services/recruiting/v1/jobs
//   Content-Type: application/json
//   {"keywords":"","locale":"de_DE","location":"","pageNumber":0,"sortBy":"recent"}
//   → {"jobSearchResult":[{"response":{id,unifiedStandardTitle,unifiedUrlTitle,
//        jobLocationShort:[…],unifiedStandardStart:"6/18/26",…}}], "totalJobs":N}
// 10 results/page; pageNumber is 0-based. The detail URL the site itself builds
// (from searchResultsUnify.js) is {origin}/job/{urlTitle}/{id}-{locale}.
//
// CRITICAL — locale gating: the API only returns a posting under a locale it was
// published in (each record carries `supportedLocales`). The same tenant reports
// wildly different totals per locale — MAN: de_DE=601 but en_US=8; TRATON: en_US
// only; Hexagon: en_GB only (de_DE/en_US both 0). A hardcoded locale would miss
// entire tenants, so we DISCOVER each tenant's advertised locales from the
// language switcher on {origin}/search/ (the `locale=xx_XX` links), query every
// one, and dedup by job id. CSB carries a real posting date, so postedAt is set.
//
// The classic career site (career<N>.successfactors.eu/career?company=<ID>) is
// neither RMK nor CSB: providers/successfactors-classic.mjs reads it, and
// detect() below leaves its URLs to that provider.
//
// Strategy selection: `sfVariant: csb` on the portal entry forces CSB directly;
// otherwise the RMK tile path runs first and, only if it yields zero postings
// (the empty-shell signature), we fall back to CSB automatically.

const MAX_PAGES = 40; // default cap on tile pages per RMK read (the default set, or one locale)
const MAX_JOBS = 1000; // default cap on total postings pulled per site (both strategies)
// Opt-in ceilings. An entry may raise the defaults with `max_pages` / `max_jobs`
// up to these bounds; without either key the defaults above apply unchanged.
const RMK_MAX_PAGES_CEILING = 400;
const MAX_JOBS_CEILING = 10000;

// CSB knobs.
const CSB_PAGE_SIZE = 10; // fixed by the /services/recruiting/v1/jobs API
const CSB_MAX_PAGES_PER_LOCALE = 100; // default cap per locale (100*10 = 1000 postings)
const CSB_MAX_PAGES_CEILING = 500; // opt-in ceiling per locale via `max_pages`
const CSB_MAX_LOCALES = 16; // guard against a tenant advertising an absurd locale list
// The API's own default sort ("recent", which the site itself sends) is not a
// stable order: each page request reshuffles ties, so offset paging returned
// only ~400 distinct ids of BMW's 521 per pass. "date" is nearly stable; a
// second sweep picks up the few same-day ties it still shuffles across pages.
const CSB_SORT = 'date';
const CSB_SWEEPS = 2;
// Pages per locale fetched in parallel once page 0 has reported totalJobs. Each
// call returns only 10 postings, so a 500-job tenant was ~50 calls in a row.
const CSB_PAGE_CONCURRENCY = 6;
// Locales tried when /search/ discovery yields nothing (fetch failed / markup
// changed). de_DE + en_US cover the DACH targets this provider is aimed at.
const CSB_DEFAULT_LOCALES = ['de_DE', 'en_US'];
// Query order: the DACH-relevant, usually job-rich locales first, so a bounded
// probe (max_pages:1) hits real postings early and dedup keeps a sensible URL
// locale for jobs published in several languages.
const CSB_LOCALE_PRIORITY = ['de_DE', 'en_US', 'en_GB', 'en_EN'];

// Host guard, applied before any robots/provider request: a SuccessFactors board
// is a public https site on a named domain (jobs.sap.com, jobs.zf.com,
// jobs.schaeffler.com, careers.te.com, *.successfactors.eu/.com, ...). Branded
// RMK domains are tenant-chosen and cannot be listed, so the allowlist is
// "public named host": no credentials, no loopback/private/link-local/metadata
// address, no bare IP, no non-default port, and https only.
/** @param {URL} u */
export function isAllowedHost(u) {
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password || u.port) return false;
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!h.includes('.') || h.startsWith('[')) return false; // single-label or IPv6 literal
  if (/^\d+(?:\.\d+){0,3}$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return false; // IPv4 in any spelling
  if (/(^|\.)(localhost|local|internal|localdomain|home\.arpa|lan)$/.test(h)) return false;
  return true;
}

/** @param {import('./_types.js').PortalEntry} entry */
export function resolveConfig(entry) {
  const raw = [entry?.api, entry?.careers_url].find((v) => typeof v === 'string' && v.trim());
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!isAllowedHost(u)) return null;
  // Preserve a brand/tenant path prefix when the configured URL carries one —
  // some holding companies run several acquired brands off one shared RMK
  // instance, disambiguated by a path segment instead of a separate domain
  // (e.g. careers.nemetschek.com/Bluebeam/ vs. .../Vectorworks/). Strip a
  // trailing known-endpoint segment — /search/ (the page tenants commonly
  // configure as careers_url), or one of the API paths this module itself
  // builds below (/tile-search-results/, /services/recruiting/v1/jobs), in
  // case an `api:` override points straight at one — plus any trailing
  // slash, so all of those collapse to the same brand-scoped base instead of
  // doubling the endpoint segment onto itself. Single-domain tenants (the
  // common case) have an empty pathname, so base === origin unchanged.
  //
  // A saved-search "category" page, /go/<Category-Name>/<numericId>/ (with an
  // optional /<offset>/ once it is paginated, /go/All-Jobs/9170201/25/), is the
  // URL people copy from a careers page. It is not a brand prefix: tacked in
  // front of /tile-search-results/ it answers 200 with a full page and zero
  // tiles, which reads as a healthy empty board. Strip it so the tile endpoint
  // resolves to the tenant root; a brand segment in FRONT of /go/ survives
  // (/Bluebeam/go/X/123/ -> /Bluebeam).
  //
  // A posting page, /job/<Title>/<id>/ (RMK) or /job/<Title>/<id>-<locale>
  // (CSB), is no prefix either: copied as careers_url it read as an empty
  // board. Strip it the same way, keeping a brand segment in front of it.
  const path = u.pathname
    .replace(/\/job\/[^/]+\/\d+(?:-[a-z]{2}_[a-z]{2})?\/?$/i, '')
    .replace(/\/go\/[^/]+\/\d+(?:\/\d+)?\/?$/i, '')
    .replace(/\/(?:search|tile-search-results|services\/recruiting\/v1\/jobs)\/?$/i, '')
    .replace(/\/+$/, '');
  const base = u.origin + path;
  return {
    origin: u.origin,
    base,
    tileApi: `${base}/tile-search-results/`,
    // jobBase stays origin-only: RMK tile data-url paths for a brand-scoped
    // tenant already carry the brand segment (confirmed against Nemetschek's
    // /Bluebeam/tile-search-results/ output), so prefixing base here would
    // double it up.
    jobBase: u.origin,
    jobsApi: `${base}/services/recruiting/v1/jobs`,
    searchPage: `${base}/search/`,
  };
}

/** @param {string} s */
function clean(s) {
  return decodeEntities(s.replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

// RMK job paths encode the city as the leading slug segment:
//   /job/{City-Words}-{Title-Words}-{reqCode}/{id}/
// When the tenant doesn't render a dedicated city field we recover the city by
// stripping the title (and trailing code) off the front slug. We anchor on the
// first two title words — a prefix the slug always reproduces verbatim, unlike
// the title's tail where punctuation like "(m/w/d)" gets mangled.
/** @param {string} dataUrl @param {string} title */
export function cityFromSlug(dataUrl, title) {
  let path;
  try {
    path = decodeURIComponent(dataUrl);
  } catch {
    path = dataUrl;
  }
  const m = path.match(/\/job\/([^/]+)\//);
  if (!m) return '';
  const slug = m[1].toLowerCase();
  const words = title.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!words || !words.length) return '';
  // Anchor on the first two title words, but allow ANY run of non-alphanumerics
  // between them — in the slug those words may be joined by "-", "-amp-" (a
  // decoded "&"), or several hyphens, none of which survive the title's word
  // split. A rigid "word-word" anchor would miss "Program & Release" → "program-&amp;-release".
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let anchorRe;
  try {
    // Start on a whole slug word: a title of "IT" must not match inside "detroit".
    // The end stays open, because a slug can drop a "/" ("S/4HANA" → "S4HANA").
    anchorRe = new RegExp(`(?<![\\p{L}\\p{N}])${words.slice(0, 2).map(esc).join('[^\\p{L}\\p{N}]+')}`, 'u');
  } catch {
    return '';
  }
  const hit = slug.match(anchorRe);
  if (!hit || hit.index === undefined || hit.index <= 0) return '';
  return slug
    .slice(0, hit.index)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

// The value div of one tile field: id="…-section-{name}-value">. The sibling
// label span refers to the same id in aria-describedby, so a looser match would
// also take the label text.
/** @param {string} block @param {string} name */
function sectionValue(block, name) {
  const m = block.match(new RegExp(`id="[^"]*-section-${name}-value">([\\s\\S]*?)</div>`));
  return m ? m[1] : '';
}

// With "United States" in always_allow, location_filter can still read a
// 2-letter code after a comma as a US state ("Tübingen, DE" as Delaware), while
// a country name is never a state code. So a country code becomes the English
// country name ("Germany"). Only an upper-case code is read as ISO: tenants
// also write their own short forms in mixed case ("Ir" for Ireland, "Ge" for
// Germany). "NA" means "not available".
//   - A country field holds only a country, so a code there becomes a name
//     (countryFieldName).
//   - A place the tenant renders has its country last, before a postal code:
//     "München, BY, DE, 80802". The code becomes a name only if a part (the
//     state) stands between it and the city. In "City, XX", XX can also be a
//     state or a canton: "Holland, MI" is Michigan, "Tägerwilen, TG" is
//     Thurgau, while "Pune, IN" is India. So that shape stays as the tenant
//     wrote it (renderedPlaceCountry).
// A code for a country that the rest of the place already names is dropped
// ("Germany, DE" becomes "Germany").
/** @param {string} code */
const isoName = (code) => (/^[A-Z]{2,3}$/.test(code) && !CSB_PLACEHOLDER_RE.test(code) ? countryNameFromIso(code) : '');

/** @param {string} value */
function countryFieldName(value) {
  return isoName(value) || value;
}

/** @param {string} place */
function renderedPlaceCountry(place) {
  const parts = place.split(',').map((p) => p.trim());
  let last = parts.length - 1;
  while (last > 0 && (/\d/.test(parts[last]) || CSB_PLACEHOLDER_RE.test(parts[last]))) last--;
  const name = last > 0 ? isoName(parts[last]) : '';
  if (!name) return place;
  const rest = parts.filter((_, i) => i !== last);
  if (rest.some((p) => hasWholeWord(p, name))) return rest.join(', ');
  return last >= 2 ? parts.with(last, name).join(', ') : place;
}

// Each tenant chooses which fields its tiles render. The location comes from
// the first field that is present:
//   location       "Charlotte, NC, US, 28262"
//   multilocation  the same shape; some tenants render only this field
//   city           "Schweinfurt"
//   the URL slug   cityFromSlug, when the tile renders none of these fields
// A city from the city field or from the slug has no country. If the tile also
// renders a country field ("IN"), the country is appended to each city. A field
// can hold several places separated by <br>, and a tenant's own field can also
// separate them with " • ". The function returns the places one per entry
// (Job.locations); the location joins them with " / ", as on CSB.
/** @param {string} block @param {string} path @param {string} title @returns {string[]} */
function tilePlaces(block, path, title) {
  /** @param {string} name */
  const field = (name) => {
    /** @type {string[]} */
    const out = [];
    for (const part of sectionValue(block, name).split(/<br\s*\/?>/i)) {
      const s = cleanCsbLocation(part);
      if (s && !out.includes(s)) out.push(s);
    }
    return out;
  };
  for (const name of ['location', 'multilocation']) {
    const full = field(name);
    if (full.length) return [...new Set(full.flatMap((p) => p.split(/\s+•\s+/)).map(renderedPlaceCountry))];
  }
  const fromField = [...new Set(field('city').flatMap((p) => p.split(/\s+•\s+/)))];
  const slugCity = fromField.length ? '' : cityFromSlug(path, title);
  const cities = fromField.length ? fromField : slugCity ? [slugCity] : [];
  const country = field('country').map(countryFieldName).join(' / ');
  if (!country) return cities;
  return cities.length ? cities.map((city) => (hasWholeWord(city, country) ? city : `${city}, ${country}`)) : [country];
}

// Parse one page fragment into raw {id, title, url, location, locations?} records.
// Each posting renders three responsive copies (desktop/tablet/mobile) inside
// one <li>; a single <li> per id means the top-level dedup already collapses
// them, and within a block the first match of each field wins.
/** @param {string} htmlText @param {string} jobBase */
export function parseTiles(htmlText, jobBase) {
  const out = [];
  const tileRe = /<li class="job-tile job-id-(\d+)\b[\s\S]*?<\/li>/g;
  let t;
  while ((t = tileRe.exec(htmlText)) !== null) {
    const id = t[1];
    const block = t[0];
    const urlM = block.match(/data-url="([^"]+)"/);
    if (!urlM) continue;
    const titleM = block.match(/class="jobTitle-link[^"]*"[^>]*>([\s\S]*?)<\/a>/);
    const title = titleM ? clean(titleM[1]) : '';
    if (!title) continue;
    // data-url is an HTML attribute, so a literal "&" in the path arrives as
    // &amp;. Decode entities (but not percent-encoding — %28 etc. stays) before
    // both URL building and slug parsing, so the "amp" of &amp; can't leak into
    // the recovered city.
    const path = decodeEntities(urlM[1]);
    const places = tilePlaces(block, path, title);
    const trimmedPath = path.trim();
    if (!trimmedPath) continue;
    if (trimmedPath.startsWith('//')) {
      try {
        const resolved = new URL(trimmedPath, jobBase);
        if (resolved.origin !== new URL(jobBase).origin) continue;
      } catch {
        continue;
      }
    }
    let url;
    if (/^https?:\/\//i.test(trimmedPath)) {
      // An absolute data-url must stay on the tenant's own origin, the rule the
      // "//host" branch above applies: a tile response carrying an off-host
      // absolute URL otherwise becomes Job.url on an attacker host.
      let parsedUrl;
      try {
        parsedUrl = new URL(trimmedPath);
      } catch {
        continue;
      }
      if (parsedUrl.origin !== new URL(jobBase).origin) continue;
      url = trimmedPath;
    } else {
      let parsedUrl;
      try {
        parsedUrl = new URL(trimmedPath, jobBase);
      } catch {
        continue;
      }
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') continue;
      url = parsedUrl.origin === new URL(jobBase).origin
        ? jobBase + (trimmedPath.startsWith('/') ? trimmedPath : '/' + trimmedPath)
        : parsedUrl.href;
    }
    out.push({ id, title, url, location: places.join(' / '), ...(places.length > 0 ? { locations: places } : {}) });
  }
  return out;
}

// ── CSB helpers ──────────────────────────────────────────────────────────────

// Pull the tenant's advertised locales from the {origin}/search/ page (read by
// both strategies). The language switcher renders them as
// `/search/?q=&startrow=0&locale=xx_XX` links
// (HTML-escaped, so `&amp;` — the regex just anchors on `locale=`). Returns a
// de-duped, priority-ordered list of at most CSB_MAX_LOCALES; empty when the
// markup carries none. listLocales returns the whole list, so a caller can tell
// which locales the limit left out.
/** @param {string} html */
export function listLocales(html) {
  const found = new Set();
  const re = /locale=([a-z]{2}_[A-Z]{2})\b/g;
  let m;
  while ((m = re.exec(html)) !== null) found.add(m[1]);
  const all = [...found];
  const prio = (loc) => {
    const i = CSB_LOCALE_PRIORITY.indexOf(loc);
    return i === -1 ? CSB_LOCALE_PRIORITY.length : i;
  };
  all.sort((a, b) => prio(a) - prio(b) || a.localeCompare(b));
  return all;
}

/** @param {string} html */
export function extractLocales(html) {
  return listLocales(html).slice(0, CSB_MAX_LOCALES);
}

// CSB posting dates are rendered in the query locale's short format: en_US
// sends M/D/YY ("6/18/26"), de_DE D.M.YY ("20.11.23"), fr_FR and pt_BR
// D/M/YYYY ("05/10/2026"), hu_HU "2025. 07. 03.". Slashes are month-first only
// for the US locales; with no locale they stay month-first as before. A 2-digit
// year is 20YY. Anything unexpected yields undefined so a consumer sees
// "unknown date" rather than a bogus timestamp.
const CSB_MONTH_FIRST_LOCALES = new Set(['en_US', 'es_US']);

/** @param {unknown} raw @param {string} [locale] */
export function parseCsbDate(raw, locale) {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  let month, day, year;
  const slash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  const dot = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  const yearFirst = s.match(/^(\d{4})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})\.?$/);
  if (slash) {
    [, month, day, year] = slash;
    if (locale && !CSB_MONTH_FIRST_LOCALES.has(locale)) [month, day] = [day, month];
  } else if (dot) {
    [, day, month, year] = dot;
  } else if (yearFirst) {
    [, year, month, day] = yearFirst;
  } else {
    return undefined;
  }
  const m = Number(month);
  const d = Number(day);
  let y = Number(year);
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const ms = Date.UTC(y, m - 1, d);
  return new Date(ms).getUTCDate() === d ? ms : undefined;
}

// jobLocationShort is an array of strings like "Karlovy Vary, CZE, 36004<br/>"
// (one per work location). Strip the trailing <br/> and any other markup, drop
// empties, and join multiple locations with " / ".
//
// The jobs API also appends a comma after the last field ("Bend, OR, USA, ").
// clean() is shared with titles, which may legitimately end in a comma, so
// the extra comma comes off here only. Interior commas and a postal code stay.
/** @param {unknown} raw */
export function cleanCsbLocation(raw) {
  const parts = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  const cleaned = [];
  for (const p of parts) {
    const s = clean(String(p)).replace(/,+$/, '').trim();
    if (s && !cleaned.includes(s)) cleaned.push(s);
  }
  return cleaned.join(' / ');
}

// Some tenants omit jobLocationShort and send the place in custom fields that
// the tenant names, for example custprimecity "Bengaluru" and
// custCountryRegion ["India"]. For a record without jobLocationShort, the
// places are built from 3 parts, "Place, State, Country":
//   place    the first field whose name contains "city"; if there is none, the
//            first field whose name contains "location" (sfstd_jobLocation_obj,
//            custLocation). jobLocationShort/Long/Country/State and the
//            coordinates are not a place on their own. Each value of the field
//            is one place.
//   state    the first field whose name contains "state" or "province"
//   country  the first field whose name contains "country"; a code there
//            becomes the country name, as on RMK (countryFieldName)
// The state and the country are added to each place, unless the place already
// names them ("Gauting, Germany" with country "DE" stays "Gauting, Germany").
// A field whose name contains "type" holds a work mode ("Hybrid"), so no part
// comes from it. A field value is a string or an array of strings; any other
// value is skipped. A placeholder ("Others", "N/A", "-") is not a place, so it
// is dropped from the values, and a field with no other value is skipped.
// If no field name says where the job is (a generic "filter7"), there is no
// place. The function returns the places one per entry (Job.locations).
const CSB_PLACEHOLDER_RE = /^(?:others?|n\/?a|none|-+)$/i;

/** @param {Record<string, unknown>} r @returns {string[]} */
export function csbFieldPlaces(r) {
  /** @param {RegExp} re @param {RegExp} [not] @param {(s: string) => string} [map] @returns {string[]} */
  const pick = (re, not, map = (s) => s) => {
    for (const [key, value] of Object.entries(r)) {
      if (!re.test(key) || /type/i.test(key) || not?.test(key)) continue;
      const values = (Array.isArray(value) ? value : [value])
        .filter((v) => typeof v === 'string')
        .map((v) => cleanCsbLocation(v))
        .filter((s) => s && !CSB_PLACEHOLDER_RE.test(s))
        .map(map);
      if (values.length) return [...new Set(values)];
    }
    return [];
  };
  const places = pick(/city/i);
  if (!places.length) places.push(...pick(/location/i, /short|long|coordinates|state|province|country/i));
  const state = cleanCsbLocation(pick(/state|province/i));
  const country = cleanCsbLocation(pick(/country/i, undefined, countryFieldName));
  /** @type {string[]} */
  const out = [];
  for (const place of places.length ? places : ['']) {
    /** @type {string[]} */
    const parts = place ? [place] : [];
    for (const extra of [state, country]) {
      if (extra && !parts.some((p) => hasWholeWord(p, extra))) parts.push(extra);
    }
    const s = parts.join(', ');
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

// Map one CSB jobs-API response to raw {id, title, url, location, locations?, postedAt}.
// Records nest the useful fields under `.response`; a record without an id or a
// title is skipped (can't build a stable dedup key or a meaningful listing).
/** @param {any} json @param {{origin:string, base?:string}} cfg @param {string} locale */
export function parseCsbJobs(json, cfg, locale) {
  const list = Array.isArray(json?.jobSearchResult) ? json.jobSearchResult : [];
  const out = [];
  for (const item of list) {
    const r = item?.response;
    if (!r) continue;
    const id = r.id != null ? String(r.id) : '';
    const title = clean(String(r.unifiedStandardTitle || r.jobTitle || ''));
    if (!id || !title) continue;
    // The site builds the slug from urlTitle/unifiedUrlTitle. The slug is purely
    // cosmetic — the server keys only on the {id}-{locale} tail (a stub slug
    // resolves the same posting) — but tenants render it inconsistently: some
    // percent-encode it ("Oper%C3%A1tor-…"), others leave HTML entities in
    // ("Mergers-&amp;-Acquisitions"). Decode entities, then drop the URL-
    // structural chars (& ? #) a raw entity would otherwise inject into the
    // path, leaving any existing %XX escapes untouched.
    const slug = (decodeEntities(String(r.unifiedUrlTitle || r.urlTitle || 'job')).trim() || 'job')
      .replace(/[?#&\s/\\]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^-|-$/g, '') || 'job';
    // "." and ".." (also as %2e) are path dot-segments: /job/../1-en_US resolves to
    // /1-en_US and drops the posting route. Same cosmetic fallback as a blank slug.
    const safeSlug = /^(?:\.|%2e){1,2}$/i.test(slug) ? 'job' : slug;
    const url = `${cfg.base || cfg.origin}/job/${safeSlug}/${id}-${locale}`;
    const short = cleanCsbLocation(r.jobLocationShort);
    const places = short ? [] : csbFieldPlaces(r);
    out.push({
      id,
      title,
      url,
      location: short || places.join(' / '),
      ...(places.length > 0 ? { locations: places } : {}),
      postedAt: parseCsbDate(r.unifiedStandardStart, locale),
    });
  }
  return out;
}

/** Positive integer config value, else null. */
function posInt(v) {
  return Number.isInteger(v) && v > 0 ? v : null;
}

/**
 * Resolve the caps for one strategy. `raised` is true when the entry asks for
 * more than the defaults — the only case that adds request volume. A `max_pages` below the CSB default still
 * lowers the per-locale cap as before; on RMK it is only honored upward.
 * @param {any} entry @param {'rmk'|'csb'} kind
 */
export function resolveLimits(entry, kind) {
  const mp = posInt(entry?.max_pages);
  const mj = posInt(entry?.max_jobs);
  const defPages = kind === 'csb' ? CSB_MAX_PAGES_PER_LOCALE : MAX_PAGES;
  const ceiling = kind === 'csb' ? CSB_MAX_PAGES_CEILING : RMK_MAX_PAGES_CEILING;
  let maxPages = defPages;
  if (mp !== null) maxPages = kind === 'csb' ? Math.min(mp, ceiling) : Math.max(defPages, Math.min(mp, ceiling));
  const maxJobs = mj !== null ? Math.min(mj, MAX_JOBS_CEILING) : MAX_JOBS;
  return { maxPages, maxJobs, raised: maxPages > defPages || maxJobs > MAX_JOBS };
}

// CSB strategy: discover locales, paginate the JSON jobs API per locale, dedup
// by id across locales+pages. `total` from the first page bounds pagination;
// an empty/short page also stops the loop.
//
// `probe: true` marks the post-RMK fallback probe: RMK already answered (the
// board is reachable, just empty of tiles), so an all-locales CSB failure must
// NOT read as a dead board — return [] instead of throwing.
/** @param {import('./_types.js').PortalEntry} entry @param {any} cfg @param {import('./_types.js').Context} ctx @param {{probe?: boolean}} [opts] */
async function fetchCsb(entry, cfg, ctx, { probe = false, quiet = false } = {}) {
  // The post-RMK probe only looks for the empty-shell signature: defaults, so an
  // RMK entry's raised max_pages is never read as a CSB raise.
  const limits = resolveLimits(probe ? { ...entry, max_pages: undefined, max_jobs: undefined } : entry, 'csb');
  const { maxPages } = limits;
  // A quiet probe (the entry will be re-read in full at its own limits) only needs
  // to learn whether the board has any posting, so it stops at the first one and
  // the full read does not repeat its requests.
  const maxJobs = quiet ? 1 : limits.maxJobs;
  let locales = CSB_DEFAULT_LOCALES;
  try {
    const html = await ctx.fetchText(cfg.searchPage, { redirect: 'error', headers: { accept: 'text/html' } });
    const discovered = extractLocales(html);
    if (discovered.length) locales = discovered;
  } catch {
    // Discovery is best-effort; fall back to the default locale set.
  }

  const jobs = [];
  const truncated = [];
  const seen = new Set();
  // When EVERY locale fails without a single successful request the board is
  // unreachable, not empty — THROW so scan/portal-health record a failure
  // instead of "live but empty" (meituan/tencent idiom). The FIRST failure is
  // retained and surfaced: later locales usually fail for the same root cause,
  // and keeping the first makes the thrown error deterministic.
  let succeededOnce = false;
  let firstErr = null;

  for (const locale of locales) {
    if (jobs.length >= maxJobs) {
      truncated.push(`locales not read: ${locales.slice(locales.indexOf(locale)).join(', ')}`);
      break;
    }
    const fetchPage = (page) => ctx.fetchJson(cfg.jobsApi, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ keywords: '', locale, location: '', pageNumber: page, sortBy: CSB_SORT }),
    });
    let total = null;
    let failed = false;
    // True only when a cap (page or job) ended the read of this locale. A short
    // page, an empty page, the reported total, or a fetch error are not caps.
    let capHit = false;
    const localeIds = new Set();
    for (let sweep = 0; sweep < CSB_SWEEPS; sweep++) {
      const lastPageFor = (count) => Math.min(maxPages - 1, Math.ceil(count / CSB_PAGE_SIZE) - 1);
      let lastPage = total === null ? maxPages - 1 : lastPageFor(total);
      let page = 0;
      // Page 0 carries totalJobs. With a total known, the remaining pages go out
      // CSB_PAGE_CONCURRENCY at a time; without one we cannot tell where the
      // board ends, so pages stay one at a time and a short page stops the loop.
      pages: while (page <= lastPage) {
        const width = total === null ? 1 : CSB_PAGE_CONCURRENCY;
        const batch = Array.from({ length: Math.min(width, lastPage - page + 1) }, (_, i) => page + i);
        const results = await Promise.allSettled(batch.map(fetchPage));
        for (let i = 0; i < batch.length; i++) {
          const result = results[i];
          if (result.status === 'rejected') {
            firstErr ??= result.reason;
            failed = true;
            // Keep successful siblings from this batch before leaving the locale.
            continue;
          }
          succeededOnce = true;
          const json = result.value;
          if (total === null) {
            total = Number.isFinite(json?.totalJobs) && json.totalJobs >= 0 ? json.totalJobs : null;
            if (total !== null) lastPage = lastPageFor(total);
          }
          // Page-fullness checks below use the raw response count, not rows.length:
          // parseCsbJobs drops id/title-less records, and a full API page with a
          // few dropped records would otherwise look "short" and stop pagination
          // before reaching later pages that still hold valid jobs.
          const rawCount = Array.isArray(json?.jobSearchResult) ? json.jobSearchResult.length : 0;
          if (rawCount === 0) break pages;
          const rows = parseCsbJobs(json, cfg, locale);

          for (const row of rows) {
            localeIds.add(row.id);
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            const job = { title: row.title, url: row.url, company: entry.name, location: row.location };
            if (row.locations) job.locations = row.locations;
            if (typeof row.postedAt === 'number') job.postedAt = row.postedAt;
            jobs.push(job);
            if (jobs.length >= maxJobs) {
              capHit = total === null || localeIds.size < total;
              break pages;
            }
          }
          if (batch[i] === maxPages - 1 && rawCount >= CSB_PAGE_SIZE && (total === null || (batch[i] + 1) * CSB_PAGE_SIZE < total)) capHit = true;
          // Stop once we've covered the reported total, or on a short page.
          if (total !== null && (batch[i] + 1) * CSB_PAGE_SIZE >= total) break pages;
          if (rawCount < CSB_PAGE_SIZE) break pages;
        }
        if (failed) break pages;
        page = batch[batch.length - 1] + 1;
      }
      if (failed || total === null || localeIds.size >= total || jobs.length >= maxJobs) break;
    }
    // A cap, not a failure or the natural end, stopped this locale: say so instead
    // of returning a silent subset.
    // A cap seen in an early sweep no longer applies once a later sweep has read
    // every posting the board reported.
    if (capHit && total !== null && localeIds.size >= total) capHit = false;
    if (capHit) truncated.push(total !== null ? `${locale} ${localeIds.size} of ${total} jobs` : `${locale} ${localeIds.size} jobs, total unknown`);
  }
  if (truncated.length && !quiet) {
    warnTruncated(entry, truncated.join('; '), 'csb', maxPages, maxJobs);
    if (!probe && !boardTruncation(jobs)) {
      markTruncated(jobs, jobs.length >= maxJobs ? 'job-cap' : 'page-cap', { fetched: jobs.length });
    }
  }
  if (!probe && !succeededOnce && firstErr) throw firstErr;
  if (!quiet && firstErr && succeededOnce && (!probe || jobs.length > 0)) {
    markTruncated(jobs, 'fetch-error', { fetched: jobs.length });
  }
  return jobs;
}

// Names the entry and the knobs that raise the cap that stopped the read, in
// the wording eightfold.mjs uses for the same situation.
/** @param {any} entry @param {string} what @param {'rmk'|'csb'} kind @param {number} maxPages @param {number} maxJobs */
function warnTruncated(entry, what, kind, maxPages, maxJobs) {
  const pages = kind === 'csb' ? `max_pages=${maxPages} per locale` : `max_pages=${maxPages}`;
  console.error(`⚠️  successfactors: ${entry.name} truncated at ${pages}, max_jobs=${maxJobs} (${what}) — raise max_pages and/or max_jobs on this entry for more`);
}

// RMK strategy: the original /tile-search-results/ HTML-fragment scraper.
//
// Locale gating applies here too: without a `locale` param the tile endpoint
// returns only the tenant's default-locale set. On some tenants every locale
// lists the same postings (one id, one URL); on others each locale lists
// different postings, and the default set is only one of them. So after the
// default read, every locale the /search/ language switcher advertises is read
// with `&locale=xx_XX`, and postings are deduped by id. A posting URL carries
// no locale, and the site opens it in its own locale, so the URL and the dedup
// key do not depend on the read that found the posting. `max_pages` bounds
// each read and `max_jobs` the whole board, as on CSB.
//
// The locale reads are skipped for a bounded probe (ctx.maxPages) and for an
// empty default read (the CSB empty-shell signature). Every request goes through
// fetchTextWithRetry. When the result may miss a locale (max_jobs reached before
// it, the /search/ page failed, a locale read failed, or the page lists more
// locales than CSB_MAX_LOCALES), the provider warns and marks the result.
/** @param {import('./_types.js').PortalEntry} entry @param {any} cfg @param {import('./_types.js').Context} ctx */
async function fetchRmk(entry, cfg, ctx) {
  // A bounded probe (ctx.maxPages, e.g. verify-portals) never raises the cap, so
  // it stops at ctx.maxPages without warning.
  const probeLimit = posInt(ctx?.maxPages);
  const { maxPages: cappedPages, maxJobs } = resolveLimits(
    probeLimit ? { ...entry, max_pages: undefined, max_jobs: undefined } : entry, 'rmk');
  const maxPages = probeLimit ? Math.min(cappedPages, probeLimit) : cappedPages;
  const jobs = [];
  const seen = new Set();
  // Caps that stopped a read (raising max_pages / max_jobs helps), and locales
  // that were not read for another reason (raising the limits does not help).
  const truncated = [];
  const unread = [];
  // The cap that stopped each read, for the marker: the final job count alone
  // cannot tell a page cap from a board that ended on its own at max_jobs.
  const capReasons = new Set();
  // A failed default read fails the board; a failed locale read only marks the
  // result as partial.
  const defaultCap = await readRmkPass(entry, cfg, ctx, { locale: null, maxPages, maxJobs, probeLimit, jobs, seen });
  if (defaultCap) {
    capReasons.add(defaultCap);
    truncated.push(`stopped at ${Math.min(jobs.length, maxJobs)} jobs, more were still being returned`);
  }
  if (!probeLimit && jobs.length > 0) {
    let locales = [];
    try {
      const all = listLocales(await fetchTextWithRetry(ctx, cfg.searchPage, { redirect: 'error', headers: { accept: 'text/html' } }));
      locales = all.slice(0, CSB_MAX_LOCALES);
      if (all.length > locales.length) unread.push(`over the ${CSB_MAX_LOCALES}-locale limit: ${all.slice(locales.length).join(', ')}`);
    } catch (err) {
      unread.push(`locale list not read: ${err?.message || err}`);
    }
    for (let i = 0; i < locales.length; i++) {
      const locale = locales[i];
      if (jobs.length >= maxJobs) {
        capReasons.add('job-cap');
        truncated.push(`locales not read: ${locales.slice(i).join(', ')}`);
        break;
      }
      try {
        const localeCap = await readRmkPass(entry, cfg, ctx, { locale, maxPages, maxJobs, probeLimit, jobs, seen });
        if (localeCap) {
          capReasons.add(localeCap);
          truncated.push(`${locale} stopped at a cap, more were still being returned`);
        }
      } catch (err) {
        unread.push(`${locale} failed: ${err?.message || err}`);
      }
    }
  }
  const cappedResult = jobs.slice(0, maxJobs);
  if (truncated.length) {
    warnTruncated(entry, truncated.join('; '), 'rmk', maxPages, maxJobs);
    // A page cap wins over a job cap: raising max_jobs alone does not read the
    // pages a page cap skipped.
    markTruncated(cappedResult, capReasons.has('page-cap') ? 'page-cap' : 'job-cap', { fetched: cappedResult.length });
  }
  // A read that did not happen outranks a cap in the marker, as on CSB: raising
  // the limits would not bring those postings back.
  if (unread.length) {
    console.error(`⚠️  successfactors: ${entry.name} read only part of its locales (${unread.join('; ')}) — the result may be partial`);
    markTruncated(cappedResult, 'fetch-error', { fetched: cappedResult.length });
  }
  // The cap is checked between pages, so the last page can overshoot it.
  return cappedResult;
}

// One paginated read of the tile endpoint, for one locale or (null) the default
// set. New postings go into the shared `jobs`/`seen`. Returns the cap that ended
// the read while the last page was still delivering new rows — i.e. the board
// very likely has more: 'job-cap' when max_jobs was reached, otherwise
// 'page-cap'. Returns null when the read ended on its own. The RMK fragment
// carries no total, so the warning can only say "at least".
/**
 * @param {any} entry @param {any} cfg @param {import('./_types.js').Context} ctx
 * @param {{ locale: string|null, maxPages: number, maxJobs: number, probeLimit: number|null, jobs: any[], seen: Set<string> }} opts
 * @returns {Promise<'job-cap'|'page-cap'|null>}
 */
async function readRmkPass(entry, cfg, ctx, { locale, maxPages, maxJobs, probeLimit, jobs, seen }) {
  const seenRaw = new Set();
  const localeParam = locale ? `&locale=${encodeURIComponent(locale)}` : '';
  let startrow = 0;
  /** @type {'job-cap'|'page-cap'|null} */
  let capped = null;
  let pageSize = 0;
  for (let page = 0; page < maxPages; page++) {
    const htmlText = await fetchTextWithRetry(ctx, `${cfg.tileApi}?startrow=${startrow}${localeParam}`, {
      redirect: 'error',
      headers: { accept: 'text/html' },
    });
    const tiles = parseTiles(htmlText, cfg.jobBase);
    // Pagination follows the rows the source returned, not the ones parseTiles kept:
    // a title-less tile must not end the walk or leave the next offset overlapping.
    const rawIds = [...htmlText.matchAll(/<li class="job-tile job-id-(\d+)/g)].map((m) => m[1]);
    if (rawIds.length === 0) break;
    // Fullness is judged on the rows the source returned, not on the tiles that
    // survived parseTiles' filtering.
    const rawTiles = rawIds.length;
    if (page === 0) pageSize = rawTiles;

    let fresh = rawIds.filter((id) => !seenRaw.has(id)).length;
    for (const id of rawIds) seenRaw.add(id);
    for (const tile of tiles) {
      if (seen.has(tile.id)) continue;
      seen.add(tile.id);
      jobs.push({
        title: tile.title,
        url: tile.url,
        company: entry.name,
        location: tile.location,
        ...(tile.locations ? { locations: tile.locations } : {}),
      });
    }
    // No new ids this page → server ignored the offset (or we've looped). Stop.
    // Counted per read: a locale that lists postings already read under another
    // locale is still walked to its end.
    if (fresh === 0) break;
    startrow += rawTiles;
    if (jobs.length >= maxJobs || page === maxPages - 1) {
      // A short final page means the board ended on its own, not at the cap.
      // Slicing that drops jobs, or a full page, means more may exist. A short page
      // after the first wins over the ceiling: the board ended on its own, even
      // when its last job is exactly the max_jobs-th.
      if (!probeLimit && (jobs.length > maxJobs || rawTiles >= pageSize)) {
        capped = jobs.length >= maxJobs ? 'job-cap' : 'page-cap';
      }
      break;
    }
  }
  return capped;
}

/** @type {Provider} */
export default {
  id: 'successfactors',

  detect(entry) {
    const raw = [entry?.api, entry?.careers_url].find((v) => typeof v === 'string' && v.trim());
    if (!raw) return null;
    const url = raw.trim();
    // The classic career site (career<N>.successfactors.eu/career?company=) is a
    // different app that answers 404 here: successfactors-classic.mjs reads it.
    if (isClassicCareerUrl(url)) return null;
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (!isAllowedHost(parsed)) return null;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (/^(?:[^.]+\.)*(?:successfactors\.(?:eu|com)|jobs2web\.com)$/.test(host)) return { url };
    // One tenant label only, stricter than the rule above on purpose: every
    // registry board on this host has one, and a nested name is not a tenant site.
    if (/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.jobs\.hr\.cloud\.sap$/.test(host)) return { url };
    return null;
  },

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) throw new Error(`successfactors: cannot resolve a public https host for ${entry?.name}`);

    // Explicit opt-in goes straight to CSB. RMK tenants (the majority) run the
    // tile scraper; only when it comes back empty — the CSB empty-shell
    // signature — do we auto-fall back to the JSON API, so an unflagged CSB
    // tenant still works and a genuinely-empty RMK board costs one extra probe.
    if (String(entry.sfVariant || '').toLowerCase() === 'csb') {
      return fetchCsb(entry, cfg, ctx);
    }
    const rmkJobs = await fetchRmk(entry, cfg, ctx);
    if (rmkJobs.length > 0) return rmkJobs;
    // RMK answered (healthy, possibly legitimately empty) — the CSB call here
    // is only a probe for the empty-shell signature, so it must not turn a
    // failing/absent CSB endpoint into a dead-board throw.
    // An opted-in entry (raised max_pages/max_jobs) that turns out to be CSB gets
    // a second read at its own limits; the bounded probe stays quiet.
    const raised = resolveLimits(entry, 'csb').raised;
    const probed = await fetchCsb(entry, cfg, ctx, { probe: true, quiet: raised });
    if (raised && probed.length > 0) {
      // The probe just saw a posting, so a failed or partial full read (the locale
      // that held it rejected or came back empty) must not shrink the board:
      // keep the probed posting and say so.
      let full = [];
      let failure = null;
      try {
        full = await fetchCsb(entry, cfg, ctx);
      } catch (err) {
        failure = err;
      }
      // Compare by the CSB posting id (the url ends /{id}-{locale}); the slug and the
      // locale can differ between the two reads of the same posting.
      const idOf = (j) => /\/(\d+)-[A-Za-z_]+\/?$/.exec(j.url)?.[1] ?? j.url;
      const have = new Set(full.map(idOf));
      const missing = probed.filter((j) => !have.has(idOf(j)));
      if (failure || missing.length > 0) {
        console.error(`⚠️  successfactors: ${entry.name} full read at the raised limits ${failure ? `failed (${failure.message})` : 'missed a posting the probe found'} — keeping the probed posting; the result may be partial`);
        if (missing.length > 0) {
          full.push(...missing);
        }
        if (failure || boardTruncation(full)) markTruncated(full, 'fetch-error', { fetched: full.length });
        return full;
      }
      return full;
    }
    return probed;
  },
};
