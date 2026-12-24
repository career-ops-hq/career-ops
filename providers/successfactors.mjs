// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { decodeEntities } from './_html-entities.mjs';
import { isClassicCareerUrl } from './successfactors-classic.mjs';
import { fetchTextWithRetry } from './_http.mjs';
import { entryForNextWalk, paginate, reportWalks, failedWalk } from './_paginate.mjs';
import { boardTruncation } from '../lib/board-truncation.mjs';

// SAP SuccessFactors provider — Recruiting Marketing (RMK, ex-jobs2web) career
// sites (Career Site Builder's branded job boards). These are the portals big
// German industrials run at their own domains (jobs.zf.com, jobs.schaeffler.com,
// jobs.hensoldt.net, jobs.sap.com, …) — all served by the same SF RMK backend.
//
// The RMK backend exposes a public, no-auth job-list fragment endpoint:
//   GET {origin}/tile-search-results/?startrow={N}
// It returns an HTML fragment (not JSON) of <li class="job-tile job-id-{id}">
// blocks, each carrying data-url (job path), the title link, and — when the
// tenant configures it — a rendered city field. We parse those out; the scanner
// contract only needs {title, url, company, location, postedAt}.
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

// Pagination ends only on proof the board is done (providers/_paginate.mjs):
// there is no page or job cap.

// CSB knobs.
const CSB_PAGE_SIZE = 10; // fixed by the /services/recruiting/v1/jobs API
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
// probe (ctx.maxPages: 1) hits real postings early and dedup keeps a sensible URL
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

// Parse one page fragment into raw {id, title, url, city} records.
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
    // Anchor on id="…-section-city-value"> — the value div. The sibling label
    // span references the same id via aria-describedby, so a looser match would
    // swallow the "City" label text too.
    const cityM = block.match(/id="[^"]*-section-city-value">([\s\S]*?)<\/div>/);
    const city = cityM ? clean(cityM[1]) : cityFromSlug(path, title);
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
    out.push({ id, title, url, location: city });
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

// Map one CSB jobs-API response to raw {id, title, url, location, postedAt}.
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
    out.push({
      id,
      title,
      url,
      location: cleanCsbLocation(r.jobLocationShort),
      postedAt: parseCsbDate(r.unifiedStandardStart, locale),
    });
  }
  return out;
}

// CSB strategy: discover locales, paginate the JSON jobs API per locale, dedup
// by id across locales+pages. `total` from the first page bounds pagination;
// an empty/short page also stops the loop.
//
// `probe: true` marks the post-RMK fallback probe: RMK already answered (the
// board is reachable, just empty of tiles), so an all-locales CSB failure must
// NOT read as a dead board — return [] instead of throwing.
/** @param {import('./_types.js').PortalEntry} entry @param {any} cfg @param {import('./_types.js').Context} ctx @param {{probe?: boolean}} [opts] */
async function fetchCsb(entry, cfg, ctx, { probe = false } = {}) {
  const healthProbe = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
  let locales = CSB_DEFAULT_LOCALES;
  try {
    const html = await ctx.fetchText(cfg.searchPage, { redirect: 'error', headers: { accept: 'text/html' } });
    const discovered = extractLocales(html);
    if (discovered.length) locales = discovered;
  } catch {
    // Discovery is best-effort; fall back to the default locale set.
  }

  const jobs = [];
  const seen = new Set();
  /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
  const walks = [];
  // When EVERY locale fails without a single successful request the board is
  // unreachable, not empty — THROW so scan/portal-health record a failure
  // instead of "live but empty" (meituan/tencent idiom). The FIRST failure is
  // retained and surfaced: later locales usually fail for the same root cause,
  // and keeping the first makes the thrown error deterministic.
  let succeededOnce = false;
  let firstErr = null;

  for (const locale of locales) {
    const walkEntry = entryForNextWalk(entry, jobs.length);
    if (walkEntry === null) {
      walks.push({ reason: 'entry-limit', fetched: jobs.length });
      break;
    }
    const localeIds = new Set();
    /** @param {number} pageNumber */
    const fetchPage = async (pageNumber) => {
      const json = await ctx.fetchJson(cfg.jobsApi, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ keywords: '', locale, location: '', pageNumber, sortBy: CSB_SORT }),
      });
      // Progress is judged on the records the API returned, not the rows
      // parseCsbJobs kept: a dropped id/title-less record must not read as
      // "no new ids" or a short page. A reply without the record list is a
      // failed page (providers/_paginate.mjs), never an empty locale.
      const raw = Array.isArray(json?.jobSearchResult) ? json.jobSearchResult : null;
      const parsed = raw ? parseCsbJobs(json, cfg, locale) : [];
      if (raw) succeededOnce = true; // an answer without the list is no proof the board is up
      for (const row of parsed) localeIds.add(row.id);
      return {
        items: parsed.filter((row) => !seen.has(row.id)),
        rows: raw,
        total: Number.isFinite(json?.totalJobs) && json.totalJobs >= 0 ? json.totalJobs : null,
        next: raw && raw.length < CSB_PAGE_SIZE ? null : pageNumber + 1,
      };
    };
    let walk = null;
    for (let sweep = 0; sweep < CSB_SWEEPS; sweep++) {
      try {
        walk = await paginate(ctx, entryForNextWalk(entry, jobs.length) ?? walkEntry, {
          start: 0, fetchPage, idOf: (row) => row.id, rowId: (record) => record?.response?.id,
          parallel: { width: CSB_PAGE_CONCURRENCY, step: (p) => p + 1 },
        });
      } catch (err) {
        // A health probe's answer (ProbePageBudgetReached, or any request
        // error) is verify-portals' to read: it propagates unwrapped, also
        // when CSB is reached through the RMK fallback.
        if (healthProbe) throw err;
        firstErr ??= err;
        walk = null;
        break;
      }
      if (walk.error) firstErr ??= walk.error;
      for (const row of walk.items) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const job = { title: row.title, url: row.url, company: entry.name, location: row.location };
        if (typeof row.postedAt === 'number') job.postedAt = row.postedAt;
        jobs.push(job);
      }
      // A second sweep only picks up ties the unstable sort moved across pages;
      // it is pointless once the locale's reported total is covered, after a
      // partial read (a further sweep would stop the same way), and in a
      // health probe (it only asks whether the board answers).
      if (walk.end === 'probe' || walk.truncated || walk.total === null || localeIds.size >= walk.total) break;
    }
    // One entry per locale walk run, null when read to its end. A truncation
    // stands even when the reported total looks covered: a total is not proof
    // of completion, and the sweep loop ends on the first truncated sweep, so
    // no later sweep ever establishes coverage after it.
    if (walk) walks.push(walk.truncated);
  }
  if (!probe && !succeededOnce && firstErr) throw firstErr;
  if (probe && jobs.length === 0) return jobs;
  if (firstErr && succeededOnce) {
    const failed = failedWalk(firstErr, jobs.length);
    if (!walks.some((w) => w?.reason === failed.reason)) walks.push(failed);
  }
  return reportWalks(jobs, 'successfactors', entry.name, walks);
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
// key do not depend on the read that found the posting. A `max_pages` on the entry
// samples each read and a `max_jobs` the whole board, as on CSB.
//
// The locale reads are skipped for a bounded probe (ctx.maxPages) and for an
// empty default read (the CSB empty-shell signature). Every request goes through
// fetchTextWithRetry. When the result may miss a locale (max_jobs reached before
// it, no time left, the /search/ page failed, a locale read failed, or the page lists more
// locales than CSB_MAX_LOCALES), the provider warns and marks the result.
/** @param {import('./_types.js').PortalEntry} entry @param {any} cfg @param {import('./_types.js').Context} ctx */
async function fetchRmk(entry, cfg, ctx) {
  const healthProbe = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
  const jobs = [];
  const seen = new Set();
  /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
  const walks = [];
  /** Locales that were not read, or not to their end, and why. @type {string[]} */
  const unread = [];

  /** One read of the tile endpoint: one locale, or (null) the default set. @param {any} walkEntry @param {string | null} locale */
  const readSet = async (walkEntry, locale) => {
    const localeParam = locale ? `&locale=${encodeURIComponent(locale)}` : '';
    /** @param {number} startrow */
    const fetchPage = async (startrow) => {
      // sortColumn=id is a total order. The fragment's default order is not: its
      // pages overlap from one request to the next, so a walk by offset missed
      // about 8% of a 1,116-posting board (2026-12-15). By id: all, no overlap.
      const htmlText = await fetchTextWithRetry(ctx, `${cfg.tileApi}?startrow=${startrow}&sortColumn=id&sortDirection=asc${localeParam}`, {
        redirect: 'error',
        headers: { accept: 'text/html' },
      });
      // Pagination follows the rows the source returned, not the ones parseTiles
      // kept: a title-less tile must not end the walk or leave the next offset
      // overlapping. The fragment carries no total, so the walk ends on an empty
      // page or a page of ids this read has already seen.
      const tiles = [...htmlText.matchAll(/<li class="job-tile job-id-(\d+)/g)].map((m) => m[1]);
      return {
        items: parseTiles(htmlText, cfg.jobBase).filter((tile) => !seen.has(tile.id)),
        rows: tiles,
        next: startrow + tiles.length,
      };
    };
    const walk = await paginate(ctx, walkEntry, { start: 0, fetchPage, idOf: (tile) => tile.id, rowId: (tileId) => tileId });
    for (const tile of walk.items) {
      seen.add(tile.id);
      jobs.push({ title: tile.title, url: tile.url, company: entry.name, location: tile.location });
    }
    walks.push(walk.truncated);
    return walk;
  };

  // A failed default read fails the board; a failed locale read only marks the
  // result as partial.
  let last = await readSet(entry, null);
  if (!healthProbe && jobs.length > 0) {
    /** @type {string[]} */
    let locales = [];
    try {
      const all = listLocales(await fetchTextWithRetry(ctx, cfg.searchPage, { redirect: 'error', headers: { accept: 'text/html' } }));
      locales = all.slice(0, CSB_MAX_LOCALES);
      if (all.length > locales.length) unread.push(`over the ${CSB_MAX_LOCALES}-locale limit: ${all.slice(locales.length).join(', ')}`);
    } catch (err) {
      unread.push(`locale list not read: ${/** @type {any} */ (err)?.message || err}`);
    }
    for (let i = 0; i < locales.length; i++) {
      const rest = locales.slice(i).join(', ');
      if (last.end === 'deadline') {
        unread.push(`out of time before: ${rest}`);
        break;
      }
      const walkEntry = entryForNextWalk(entry, jobs.length);
      if (walkEntry === null) {
        walks.unshift({ reason: 'entry-limit', fetched: jobs.length, detail: `stopped at the limit set on this entry; locales not read: ${rest}` });
        break;
      }
      try {
        last = await readSet(walkEntry, locales[i]);
      } catch (err) {
        unread.push(`${locales[i]} failed: ${/** @type {any} */ (err)?.message || err}`);
      }
    }
  }
  // Named first: which locales are missing says more than a generic reason.
  if (unread.length) {
    walks.unshift({ reason: 'fetch-error', fetched: jobs.length, detail: `read only part of its locales (${unread.join('; ')})` });
  }
  return reportWalks(jobs, 'successfactors', entry.name, walks);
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
    // Only a COMPLETE empty RMK read is the CSB empty-shell signature: a
    // partial RMK read (even one that kept zero postings) is returned as it
    // is, with its partial mark, never replaced by an unmarked CSB answer.
    if (rmkJobs.length > 0 || boardTruncation(rmkJobs)) return rmkJobs;
    // RMK answered (healthy, possibly legitimately empty) — the CSB call here
    // is only a probe for the empty-shell signature, so it must not turn a
    // failing/absent CSB endpoint into a dead-board throw.
    return fetchCsb(entry, cfg, ctx, { probe: true });
  },
};
