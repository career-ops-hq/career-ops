// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').PortalEntry} PortalEntry */

// BrassRing / Infinite Talent "Talent Gateway" (TGnewUI) provider — the ATS
// behind employer-branded career sites such as `jobs.<employer>.com`. Originally
// Kenexa BrassRing, now sold as Infinite Talent; the candidate-facing app is
// an AngularJS SPA served under the literal path segment `/TGnewUI/`.
//
// Single-company adapter, `tracked_companies:` only — each BrassRing tenant is
// one employer on its own branded host (same shape as ibm.mjs / dassault.mjs).
// There is no board-wide feed to point a `job_boards:` entry at.
//
// ── Detection ────────────────────────────────────────────────────────────
// Every tenant runs on its own branded domain (`jobs.exampleco.com` looks nothing
// like the next tenant's host), so — same reasoning as peoplesoft.mjs and
// successfactors.mjs — a hostname can never be the detect() signal. The
// tenant-agnostic signal is the URL *path*: the Talent Gateway always serves
// from a `/TGnewUI/` segment (the app spells it `TGnewUI` in page URLs and
// `TgNewUI` in its own AJAX routes, so the match is case-insensitive).
//
// ── The flow (verified live against a production tenant, 2026-11-18) ────
//   1. GET {careers_url}
//      The search page is server-rendered and carries the FIRST page of
//      results inline, in a hidden input:
//        <input id="preLoadJSON" type="hidden" value="{…HTML-escaped JSON…}">
//      That JSON holds `TotalCount`, `searchResultsResponse.Jobs.Job[]`, and
//      `SmartSearchJSONValue` (itself a JSON *string*) describing which
//      tenant-configured fields hold the location. The same response also
//      carries the hidden inputs and the anti-CSRF token step 2 needs, and
//      sets the session cookie.
//   2. POST {origin}/TgNewUI/Search/Ajax/ProcessSortAndShowMoreJobs
//      for each remaining page, as JSON, with the `RFT` header set to the
//      page's `__RequestVerificationToken` and the session cookie carried
//      over. `DocsPerPage` is honoured (verified: 200 rows in one response),
//      so a 602-posting board costs 1 GET + 3 POSTs instead of 1 + 12.
//      → {"JobsCount":602,"Jobs":{"Job":[…]}}
//
// No login, no API key, nothing a visitor doesn't get. The RFT token and the
// cookie are a same-session CSRF pair, not authentication.
//
// ── Why `description` is deliberately NOT set ───────────────────────────
// Each row carries a `jobdescription` field, which is tempting because it is
// free. Measured over one live page of 50 postings: min 429, median 953, max
// 2801 characters — while the full JD of a single one of those postings, read
// by hand off its own page, ran past that 2801-char ceiling, and several rows
// end mid-boilerplate.
// It is a server-side snippet, not the JD. ADDING_A_PROVIDER.md is explicit
// that a teaser must not be reported as a description, because scan.mjs's
// content_filter reads any description as the complete JD and would silently
// drop every posting whose required keyword fell past the cut. So the field is
// read and discarded. Do not "fix" this by passing it through.
//
// ── Requisition id ─────────────────────────────────────────────────────
// The employer's own requisition reference (one tenant spells it `308232BR`) lives in
// BrassRing's `AutoReq` field. `AutoReq` is listed in the tenant's *searchable*
// field set but is NOT returned in search-result rows (verified: absent from
// all 50 rows of a live page), so `requisitionId` is left unset rather than
// filled with `reqid` — `reqid` is the POSTING id (it is what `jobid=` in the
// row's own Link carries), and _types.js is explicit that requisitionId must
// never be populated from a posting id. `reqid` goes to `externalId`, which is
// what it actually is.
//
// ── The single most important correctness requirement ──────────────────
// A response with no `preLoadJSON` input is NOT "zero postings" — it is far
// more likely a WAF challenge, a maintenance page, or a redirect to a login.
// Reporting that as an empty board would quietly delete a whole employer from
// the scan, so it throws instead. An empty `Job[]` *inside* a well-formed
// preLoadJSON is a real zero and returns [].

import { decodeEntities } from './_html-entities.mjs';
import { coerceId } from './_ids.mjs';
import { fetchResponseWithRetry, sleep } from './_http.mjs';

const DEFAULT_DOCS_PER_PAGE = 200; // verified honoured by the endpoint
const MAX_DOCS_PER_PAGE = 500; // stay well inside what the tenant will serve
const MAX_PAGES = 25; // safety cap on request count
const MAX_JOBS = 5000; // safety cap on total postings pulled
const PAGE_DELAY_MS = 200; // polite pacing between page requests

const AJAX_PATH = '/TgNewUI/Search/Ajax/ProcessSortAndShowMoreJobs';

/** Hidden-input names the POST payload is built from. */
const HIDDEN_FIELDS = ['partnerId', 'siteId', 'linkId', 'CookieValue', 'sortBy'];

// ── cookie jar ─────────────────────────────────────────────────────────────
// _http.mjs has no shared cookie jar (only per-response Set-Cookie access via
// fetchResponse), so this is the same small local jar peoplesoft.mjs keeps.

export function createCookieJar() {
  return new Map();
}

/** @param {Map<string, string>} jar @param {unknown} setCookies */
export function updateCookieJar(jar, setCookies) {
  for (const raw of Array.isArray(setCookies) ? setCookies : []) {
    if (typeof raw !== 'string') continue;
    const pair = raw.split(';', 1)[0].trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) continue; // no '=', or an empty name — not a cookie
    jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  return jar;
}

/** @param {Map<string, string>} jar */
export function cookieHeader(jar) {
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

// ── config ─────────────────────────────────────────────────────────────────

/**
 * Claim a portals.yml entry whose URL is a Talent Gateway page.
 * @param {PortalEntry} entry
 */
export function resolveConfig(entry) {
  const raw = entry.api || entry.careers_url || '';
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  // Tenant-agnostic signal: the /TGnewUI/ path segment, any casing.
  if (!/\/tgnewui\//i.test(u.pathname)) return null;

  const cfg = entry.brassring && typeof entry.brassring === 'object' ? entry.brassring : {};
  const perPage = Number(cfg.docsPerPage);
  return {
    searchUrl: u.toString(),
    origin: u.origin,
    ajaxUrl: `${u.origin}${AJAX_PATH}`,
    docsPerPage:
      Number.isFinite(perPage) && perPage > 0
        ? Math.min(Math.floor(perPage), MAX_DOCS_PER_PAGE)
        : DEFAULT_DOCS_PER_PAGE,
    sortType: typeof cfg.sortType === 'string' && cfg.sortType ? cfg.sortType : 'LastUpdated',
  };
}

// ── page parsing ───────────────────────────────────────────────────────────

/**
 * Read one hidden input's `value`, matched on either `id` or `name`.
 *
 * Both halves matter: the Talent Gateway identifies its own state fields by
 * `id` (`id="partnerId"`, `id="CookieValue"`) but emits ASP.NET's anti-forgery
 * field by `name` only (`name="__RequestVerificationToken"`) — with no id at
 * all. Matching on `id` alone silently loses the CSRF token, and the fetch
 * then returns only the inline first page instead of the whole board.
 * Attribute order varies too, so `value` before and after is tried.
 *
 * @param {string} html @param {string} key @returns {string | null}
 */
export function readHiddenInput(html, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [];
  for (const attr of ['id', 'name']) {
    patterns.push(new RegExp(`${attr}="${esc}"[^>]*?\\svalue="([^"]*)"`, 'i'));
    patterns.push(new RegExp(`value="([^"]*)"[^>]*?\\s${attr}="${esc}"`, 'i'));
  }
  for (const re of patterns) {
    const m = re.exec(html);
    if (m) return decodeEntities(m[1]);
  }
  return null;
}

/**
 * Extract the first complete JSON object starting at or after `from`, by
 * brace matching with string/escape awareness.
 *
 * Needed because `preLoadJSON`'s attribute does not end where its JSON object
 * ends — there is trailing content inside the same attribute, so a plain
 * "slice to the closing quote, then JSON.parse" throws on the extra data, and
 * a greedy/lazy regex can't balance braces. Returns null when the object never
 * closes (truncated page — never guess).
 *
 * @param {string} s @param {number} [from]
 * @returns {string | null}
 */
export function sliceFirstJsonObject(s, from = 0) {
  const start = s.indexOf('{', from);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Pull and parse the `preLoadJSON` bootstrap payload out of the search page.
 * Throws when the input is absent or unparseable — see the correctness note in
 * the header: that is a broken/blocked page, never an empty board.
 * @param {string} html @param {string} label
 */
export function parsePreLoadJson(html, label = 'BrassRing') {
  const idx = html.search(/id="preLoadJSON"/i);
  if (idx < 0) {
    throw new Error(
      `${label}: no preLoadJSON on the Talent Gateway page — ` +
        'likely a WAF challenge, maintenance page or login redirect, not an empty board',
    );
  }
  const valueAt = html.indexOf('value="', idx);
  if (valueAt < 0) throw new Error(`${label}: preLoadJSON input carries no value attribute`);
  const decoded = decodeEntities(html.slice(valueAt + 'value="'.length));
  const objText = sliceFirstJsonObject(decoded);
  if (!objText) throw new Error(`${label}: preLoadJSON value is truncated`);
  try {
    return JSON.parse(objText);
  } catch (err) {
    throw new Error(`${label}: preLoadJSON is not valid JSON (${err.message})`);
  }
}

/**
 * The tenant chooses which `FORMTEXT*` fields hold a location, and names them
 * in `SmartSearchJSONValue.LocationCustomSolrFields` ("FORMTEXT2,FORMTEXT23,
 * Location" on the measured tenant). Reading that list instead of hardcoding `formtext23`
 * keeps the provider tenant-agnostic. Falls back to the plain `location` field.
 * @param {any} preLoad @returns {string[]} lower-cased field names, in order
 */
export function resolveLocationFields(preLoad) {
  const fallback = ['location'];
  const raw = preLoad?.SmartSearchJSONValue;
  if (typeof raw !== 'string') return fallback;
  let smart;
  try {
    smart = JSON.parse(raw);
  } catch {
    return fallback;
  }
  const list = smart?.LocationCustomSolrFields;
  if (typeof list !== 'string' || !list.trim()) return fallback;
  const fields = list
    .split(',')
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean);
  // `location` last, as the generic catch-all behind the tenant's own fields.
  const ordered = [...fields.filter((f) => f !== 'location'), 'location'];
  return ordered.length ? ordered : fallback;
}

/**
 * "18-Nov-2026" → epoch ms (UTC, for determinism). Returns undefined for any
 * shape this doesn't recognize, including a localized month name — a wrong
 * date is worse than none, since max_posting_age_days acts on it.
 * @param {unknown} raw @returns {number | undefined}
 */
export function parseBrassRingDate(raw) {
  const m = typeof raw === 'string' ? raw.trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/) : null;
  if (!m) return undefined;
  const months = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const month = months[m[2].toLowerCase()];
  if (month === undefined) return undefined;
  const day = Number(m[1]);
  const year = Number(m[3]);
  if (day < 1 || day > 31) return undefined;
  const ms = Date.UTC(year, month, day);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Flatten one row's `Questions` array into a field map. Every real field
 * (title, location, dates) lives there as {QuestionName, Value} — the row
 * object itself carries only `Link` and session/UI state.
 * @param {any} row
 */
export function rowFields(row) {
  /** @type {Record<string, string>} */
  const out = {};
  const qs = Array.isArray(row?.Questions) ? row.Questions : [];
  for (const q of qs) {
    const name = typeof q?.QuestionName === 'string' ? q.QuestionName.trim().toLowerCase() : '';
    if (!name || name in out) continue; // first wins
    out[name] = q?.Value == null ? '' : String(q.Value);
  }
  return out;
}

/**
 * Map one search-result row to a normalized Job, or null when unusable.
 * @param {any} row
 * @param {string} companyName
 * @param {string[]} locationFields
 * @returns {import('./_types.js').Job | null}
 */
export function mapJob(row, companyName, locationFields) {
  const f = rowFields(row);
  const title = decodeEntities(f.jobtitle || '').replace(/\s+/g, ' ').trim();
  // The row's own Link is the employer's branded Talent Gateway page, and it
  // carries the right siteid for that posting even when it differs from the
  // site we searched — a multi-site tenant lists one posting under one site.
  const link = typeof row?.Link === 'string' ? row.Link.trim() : '';
  if (!title || !link) return null;
  let url;
  try {
    const u = new URL(decodeEntities(link));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    url = u.toString();
  } catch {
    return null;
  }

  let location = '';
  for (const field of locationFields) {
    const v = decodeEntities(f[field] || '').replace(/\s+/g, ' ').trim();
    if (v) {
      location = v;
      break;
    }
  }

  /** @type {import('./_types.js').Job} */
  const job = { title, url, company: companyName, location };
  const postedAt = parseBrassRingDate(f.lastupdated);
  if (postedAt !== undefined) job.postedAt = postedAt;
  // `reqid` is the posting id (it is what jobid= in Link carries), so it is
  // externalId — never requisitionId. See the header note.
  const externalId = coerceId(f.reqid);
  if (externalId) job.externalId = externalId;
  return job;
}

/** @param {any} payload @returns {any[]} */
export function rowsOf(payload) {
  const job = payload?.Jobs?.Job;
  return Array.isArray(job) ? job : [];
}

// ── fetch ──────────────────────────────────────────────────────────────────

/** @type {Provider} */
export default {
  id: 'brassring',

  detect(entry) {
    const cfg = resolveConfig(entry);
    return cfg ? { url: cfg.searchUrl } : null;
  },

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) return [];
    const label = entry.name || 'BrassRing';
    const jar = createCookieJar();

    // ── step 1: the server-rendered search page ──────────────────────────
    const pageRes = await fetchResponseWithRetry(ctx, cfg.searchUrl, {
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
    updateCookieJar(jar, pageRes.headers.getSetCookie?.() ?? []);
    const html = await pageRes.text();

    const preLoad = parsePreLoadJson(html, label);
    const locationFields = resolveLocationFields(preLoad);

    /** @type {Map<string, import('./_types.js').Job>} */
    const byUrl = new Map();
    const collect = (rows) => {
      for (const row of rows) {
        if (byUrl.size >= MAX_JOBS) return;
        const job = mapJob(row, label, locationFields);
        if (job && !byUrl.has(job.url)) byUrl.set(job.url, job);
      }
    };
    collect(rowsOf(preLoad?.searchResultsResponse));

    const total = Number(
      preLoad?.TotalCount ?? preLoad?.searchResultsResponse?.JobsCount ?? byUrl.size,
    );
    // A well-formed payload with no rows is a genuine zero — report it as such.
    if (!byUrl.size && !(total > 0)) return [];

    // ── step 2: remaining pages over the AJAX endpoint ───────────────────
    const rft = readHiddenInput(html, '__RequestVerificationToken');
    const hidden = Object.fromEntries(
      HIDDEN_FIELDS.map((f) => [f, readHiddenInput(html, f) ?? '']),
    );
    // Without the CSRF token the endpoint refuses; the inline first page is
    // still real data, so return it rather than failing the whole board.
    if (!rft || !hidden.partnerId || !hidden.siteId) return [...byUrl.values()];

    const perPage = cfg.docsPerPage;
    const pageCap = Math.max(1, Number(ctx?.maxPages) || MAX_PAGES);
    const pages = Math.min(Math.ceil((total || 1) / perPage), MAX_PAGES, pageCap);

    const smart = (() => {
      try {
        return JSON.parse(preLoad?.SmartSearchJSONValue ?? '{}');
      } catch {
        return {};
      }
    })();

    for (let page = 1; page <= pages; page++) {
      if (byUrl.size >= MAX_JOBS) break;
      const body = {
        partnerId: hidden.partnerId,
        siteId: hidden.siteId,
        keyword: '',
        location: '',
        keywordCustomSolrFields: smart?.KeywordCustomSolrFields ?? '',
        locationCustomSolrFields: smart?.LocationCustomSolrFields ?? '',
        linkId: hidden.linkId,
        Latitude: 0,
        Longitude: 0,
        facetfilterfields: { Facet: [] },
        powersearchoptions: { PowerSearchOption: [] },
        SortType: cfg.sortType,
        pageNumber: page,
        DocsPerPage: perPage,
        encryptedSessionValue: hidden.CookieValue,
      };
      let payload;
      try {
        const res = await fetchResponseWithRetry(ctx, cfg.ajaxUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            RFT: rft,
            'X-Requested-With': 'XMLHttpRequest',
            referer: cfg.searchUrl,
            ...(cookieHeader(jar) ? { cookie: cookieHeader(jar) } : {}),
          },
          body: JSON.stringify(body),
        });
        updateCookieJar(jar, res.headers.getSetCookie?.() ?? []);
        payload = JSON.parse(await res.text());
      } catch {
        // Keep what the earlier pages already produced: a partial board beats
        // reporting zero for an employer that plainly has postings.
        break;
      }
      const rows = rowsOf(payload);
      if (!rows.length) break;
      const before = byUrl.size;
      collect(rows);
      // No new URLs means the tenant is repeating a page (its paging ignored
      // our pageNumber) — stop rather than loop to the cap.
      if (byUrl.size === before) break;
      if (page < pages) await sleep(PAGE_DELAY_MS, ctx);
    }

    return [...byUrl.values()];
  },
};
