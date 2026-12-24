// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { randomUUID } from 'node:crypto';
import { decodeEntities } from './_html-entities.mjs';
import { fetchJsonWithRetry, fetchTextWithRetry } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';
import { paginate, reportWalks, malformedPage } from './_paginate.mjs';
import { postedAtFromJsonLd } from './_jsonld-posted.mjs';

// Radancy (TalentBrew) provider — the career sites Radancy hosts for large
// employers (careers.munichre.com and its ERGO brands, plus many others). The
// search-results page is SERVER-rendered and paginates over bare HTTP:
//
//   GET {origin}/{lang}/search-jobs?p={N}      # 1-based; past-the-end → empty
//
// Each posting is one <li class="search-results-list__item …"> holding:
//   <a class="search-results-list__job-link …" href="/{lang}/job/{city}/{slug}/{cat}/{id}"
//      data-job-id="{id}">{Title}</a>
//   <li class="…__job-info--location"><i></i><span>{City, Country}</span></li>
// The generic `search-results-list__` class prefix is the stable TalentBrew
// markup (a second, module-numbered `job-list-NN-list__` prefix rides alongside
// it and varies per site) — we anchor on the generic one for portability.
//
// The list carries no posting date, so postedAt is omitted there and enrichDate
// reads it from the posting page's JSON-LD. detect() can't be
// host-based (branded domains), so tenants are wired with an explicit
// `provider: radancy` + a search-jobs `api:`/`careers_url`.
//
// ── Two markup generations, two transports ────────────────────────────────────
//
// (a) MODERN markup — <li class="search-results-list__item"> with a
//     `search-results-list__job-link` anchor. Parsed by parseModernResults().
//
// (b) LEGACY markup — bare <li> holding the anchor itself, no list-item class
//     to split on (seen live on careers.unitedhealthgroup.com and
//     www.kaiserpermanentejobs.org):
//       <li><a href="/job/{city}/{slug}/{org}/{id}" data-job-id="{id}">
//            <h2>{Title}</h2>
//            <span class="job-id job-info">{reqNo}</span>      (UHG only)
//            <span class="job-location">{City, State}</span>
//          </a>
//          <button class="js-save-job-btn" data-job-id="{id}">…</button></li>
//     Parsed by parseLegacyResults(). The save-job <button> repeats data-job-id,
//     which is why the parser anchors on <a> and dedupes by id.
//     search.jobs.barclays is the same family in a card layout: the title sits
//     in <strong> inside the anchor and the location is a SIBLING
//     <div class="job-location"> after </a>, so the parser also looks between
//     one anchor and the next. The title is the heading, else an element with a
//     `jobtitle` / `job-title` class token (`<span class="jobtitle">` on www.ccep.jobs). The
//     modern markup on careers.loreal.com carries `<h3 class="…__job-title">` and
//     `<span class="… job-location">` inside the link, read the same way.
//     The location element is a span, p or div
//     depending on the tenant; its class is `job-location`, or a bare
//     `location` on careers.arm.com.
//
// TRANSPORT: the plain `?p=N` HTML page is the fallback, not the preference —
// on these tenants it is catastrophically wasteful. A UHG results page is
// ~8.3 MB of which only ~10 KB is jobs: the other 8.25 MB is a ~15,000-<li>
// facet list repeated on every page. Walking all 393 pages that way moves
// ~3.2 GB to collect 5,889 postings.
//
// The same site exposes a JSON fragment endpoint that the page's own JS uses:
//   GET {listUrl}/results?…&SearchResultsModuleName=Search Results&RecordsPerPage=100
//   → {"filters": "<html>", "results": "<html>", "hasJobs": true, …}
// Two things make it dramatically cheaper, and both are required:
//   1. SearchResultsModuleName MUST be sent — without it the server returns
//      hasContent:false and an EMPTY results string (silent, not an error).
//   2. SearchFiltersModuleName MUST BE OMITTED — sending it re-attaches the
//      8.25 MB facet blob. Omitted ⇒ filters:"" and the response is ~82 KB.
// With RecordsPerPage=100 that turns UHG into 59 requests / ~4.8 MB total —
// roughly a 660x reduction in bytes moved versus the ?p=N walk.
//
// The returned fragment re-embeds <section id="search-results"
// data-total-results data-total-pages …>, so pagination is bounded by the
// server's own page count instead of probing until an empty page.
//
// Neither number is used to end the walk (providers/_paginate.mjs: a reported
// count is never an end), for two independent, live-verified reasons:
//
// 1. `data-total-results` can simply be wrong. Checked end-to-end against 9
//    live tenants: 5 collected exactly as many unique postings as they
//    claimed, but 4 (a small one and a huge one both included) fell short by
//    10-56% with no duplicate rows anywhere — the banner overstates what the
//    tenant's own search index actually serves, on both the JSON and the
//    HTML transport equally. `data-total-pages` matched the walk's own
//    natural end in those 9 cases, but not universally: a separate, much
//    larger tenant claims 229 pages while its backend silently refuses
//    anything past 100 (see the empty-page note in fetch() below). The walk's
//    own natural end (an empty page, a page of ids already seen, or a page
//    shorter than page 1) is what decides it. Comparing accumulated postings
//    against the results count would false-positive on a majority of tenants.
// 2. On one tenant (careers.munichre.com), some `CurrentPage` values behind
//    the JSON fragment endpoint intermittently replayed a stale response —
//    the same posting would show up again several pages later while another
//    was never served at all — reproducible on 9/9 consecutive runs. The
//    `?p=N` HTML transport, hitting the same underlying data over the same
//    window, showed zero such repeats. Isolated to a caching layer in front
//    of the JSON route specifically: `Cache-Control`/`Pragma: no-cache`
//    request headers made no difference (9/9 still broken), but a random
//    per-request query parameter — forcing a cache-key miss — made it 0/4
//    broken. Applied to every JSON fragment request below; harmless on
//    tenants that never had the problem (verified against 11 live tenants,
//    matching page-1 output with/without it in every case that didn't
//    already fail on its own, e.g. AT&T's oversized security headers).

// Pagination ends only on proof the board is done (providers/_paginate.mjs).
// There is no page or job cap: a silent 2,000-posting default cut every bigger
// tenant short (UHG alone lists ~5,900), and 200 pages capped both transports.
const PAGE_DELAY_MS = 150; // polite pacing — full walks are >100 sequential requests

// Page size for the JSON fragment transport. 100 is honored live by both known
// legacy tenants (UHG, Kaiser); the HTML page hard-codes 15.
const FRAGMENT_RECORDS_PER_PAGE = 100;

// The result window observed live on a very large tenant: its search index
// serves nothing past offset 10,000 (100 pages of 100, the default
// Elasticsearch/Solr `max_result_window`) while it claims more. An empty page
// exactly at that boundary, on a board that claims more results, is that
// refusal, reported as 'source-window'; any other empty page is a natural end.
const RESULT_WINDOW = 10_000;
/** @param {string} s */
function clean(s) {
  return decodeEntities(s.replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/** Resolve the search-jobs list URL from api:/careers_url; default /en. */
export function resolveListUrl(entry) {
  const raw = entry.api || entry.careers_url || '';
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  // An `http:` entry is upgraded, not fetched in the clear: this list page is
  // what the whole board is read from, and every sibling adapter treats its
  // board URL as https. The origin the fragment and posting URLs are built from
  // follows.
  u.protocol = 'https:';
  if (/\/search-jobs\/?$/.test(u.pathname)) return `${u.origin}${u.pathname.replace(/\/$/, '')}`;
  const lang = (u.pathname.match(/^\/([a-z]{2})(\/|$)/) || [])[1] || 'en';
  return `${u.origin}/${lang}/search-jobs`;
}

/**
 * Build the JSON fragment URL for a given 1-based page.
 *
 * SearchFiltersModuleName is deliberately absent — see the transport note at the
 * top of this file. Adding it back re-attaches a multi-megabyte facet blob to
 * every page and is the single most expensive mistake available here.
 *
 * `_` is a random cache-buster, not a documented TalentBrew parameter — see
 * the transport note at the top of this file for why. It must be unique per
 * call (not, say, derived from `page`): a caching layer keying on the URL
 * still produces a stable, wrong, repeatable mapping if the extra parameter
 * is itself deterministic.
 *
 * @param {string} listUrl Base search-jobs URL (no trailing slash).
 * @param {number} page 1-based page number.
 * @param {number} recordsPerPage
 */
export function buildFragmentUrl(listUrl, page, recordsPerPage = FRAGMENT_RECORDS_PER_PAGE) {
  const q = new URLSearchParams({
    ActiveFacetID: '0',
    CurrentPage: String(page),
    RecordsPerPage: String(recordsPerPage),
    Distance: '50',
    RadiusUnitType: '0',
    Keywords: '',
    Location: '',
    ShowRadius: 'False',
    IsPagination: 'True',
    CustomFacetName: '',
    FacetTerm: '',
    FacetType: '0',
    SearchResultsModuleName: 'Search Results',
    SortCriteria: '0',
    SortDirection: '0',
    SearchType: '5',
    _: randomUUID(),
  });
  return `${listUrl}/results?${q.toString()}`;
}

/**
 * Read the server's own result/page totals out of a results fragment.
 * @param {string} html
 * @returns {{totalResults: number|null, totalPages: number|null}}
 */
export function readFragmentTotals(html) {
  if (typeof html !== 'string') return { totalResults: null, totalPages: null };
  const num = (re) => {
    const m = html.match(re);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  return {
    totalResults: num(/data-total-results="(\d+)"/),
    totalPages: num(/data-total-pages="(\d+)"/),
  };
}

// The element carrying the location varies per tenant (span on UHG/KP, div on
// Barclays); the class is the stable part. It is `job-location` on those
// tenants and a bare `location` token on careers.arm.com
// (`<span class="location">Toronto, Canada</span>` beside the anchor). The bare
// token must be the whole class word, so `location-icon` and the like never match.
const LEGACY_LOCATION_RE = /class="(?:[^"]*\bjob-location\b[^"]*|(?:[^"]*\s)?location(?:\s[^"]*)?)"[^>]*>([\s\S]*?)<\/(?:span|p|div)>/i;

/**
 * Content of the element whose opening tag ends at `from`, up to its matching
 * closing tag: same-named elements nested inside are counted, so
 * `<div>a<div>b</div>c</div>` reads as `a<div>b</div>c`, not `a<div>b`. An
 * unclosed element runs to the end of the string.
 * @param {string} html @param {string} tag @param {number} from
 * @returns {string}
 */
function elementContent(html, tag, from) {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = from;
  let depth = 1;
  for (let m; (m = re.exec(html));) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(from, m.index);
  }
  return html.slice(from);
}

// A whole class token, plain or BEM-namespaced: `jobtitle`, `job-title`,
// `search-results-list__job-title`. `job-title-label` and the like are not titles.
const TITLE_CLASS_RE = /^(?:[\w-]*__)?job-?title$/i;

/** Whether an opening tag's attributes carry a title class token. @param {string} attrs */
function hasTitleClass(attrs) {
  const cls = attrs.match(/(?:^|\s)class="([^"]*)"/i);
  return !!cls && cls[1].split(/\s+/).some((token) => TITLE_CLASS_RE.test(token));
}

/**
 * The title element inside a result anchor: a heading, else an element with a
 * `job-title` or `jobtitle` class token (`<span class="jobtitle">` on
 * www.ccep.jobs, `<h3 class="search-results-list__job-title">` on
 * careers.loreal.com). Null when the anchor has neither, so the caller can fall
 * back to the anchor's own text.
 * @param {string} inner
 * @returns {string|null}
 */
function titleElementText(inner) {
  const head = inner.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
  const el = head ? null : [...inner.matchAll(/<(\w+)\b([^>]*)>/g)].find((m) => hasTitleClass(m[2]));
  const text = head ? head[1] : (el ? elementContent(inner, el[1], el.index + el[0].length) : '');
  return clean(text) || null;
}

/**
 * Resolve a posting href against the board origin and keep the result https:.
 *
 * `new URL(href, origin)` keeps the scheme an ABSOLUTE href carries, so the
 * origin upgrade in resolveListUrl() never reaches a posting link the page hands
 * back as `http:`. A posting link is http(s): anything else (javascript:, data:,
 * mailto:) is not a posting. Returns null for such an href or for one that is not
 * a valid URL, which both parsers treat as a row to skip.
 *
 * @param {string} href @param {string} origin
 * @returns {string|null}
 */
function resolvePostingUrl(href, origin) {
  let url;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  url.protocol = 'https:';
  return url.href;
}

/**
 * Parse the LEGACY markup: the anchor IS the row, with no list-item class to
 * split on. Anchored on <a> carrying both data-job-id and a /job/ href, so the
 * sibling `js-save-job-btn` <button> (which repeats data-job-id) can't produce
 * a phantom row. Attribute order is not assumed.
 *
 * @param {string} html @param {string} origin
 */
export function parseLegacyResults(html, origin) {
  if (typeof html !== 'string') return [];
  const out = [];
  const seen = new Set();
  // Anchors never nest, so a non-greedy run to </a> is a safe row boundary.
  const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  for (const [n, a] of anchors.entries()) {
    const attrs = a[1];
    const inner = a[2];
    const idM = attrs.match(/data-job-id="([^"]+)"/i);
    if (!idM) continue;
    const hrefM = attrs.match(/href="([^"]+)"/i);
    if (!hrefM) continue;
    const href = decodeEntities(hrefM[1]);
    if (!/\/job\//.test(href)) continue;
    const id = idM[1];
    if (seen.has(id)) continue;

    // Title lives in the heading. Falling back to the anchor's full text would
    // swallow the req-number and location spans (UHG renders both inside the
    // anchor), so strip element content first and only then accept bare text.
    const title = titleElementText(inner) ?? clean(inner.replace(/<span[\s\S]*?<\/span>/gi, ' '));
    if (!title) continue;

    const url = resolvePostingUrl(href, origin);
    if (!url) continue;
    // Barclays puts job-location AFTER the anchor rather than inside it, so
    // fall back to the markup up to the next anchor (to the end of the page for
    // the last row — the results fragment carries nothing else after it).
    const locM = inner.match(LEGACY_LOCATION_RE)
      || html.slice(a.index + a[0].length, anchors[n + 1]?.index ?? html.length).match(LEGACY_LOCATION_RE);
    seen.add(id);
    out.push({ id, title, url, location: locM ? clean(locM[1]) : '' });
  }
  return out;
}

/** A modern card's posting link: its href and its content. */
const MODERN_LINK_RE = /search-results-list__job-link[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/;

/**
 * How many result cards a results page carries as the source sent it, before
 * parseResults drops malformed or repeated ones: the modern list items, or the
 * distinct job ids the legacy layouts put on their links. Page fullness is read
 * from this, so one malformed card does not make a full page look short.
 * @param {string} html
 * @returns {number}
 */
export function countResultCards(html) {
  return resultCards(html).length;
}

/**
 * The result cards a page carries as the source sent it, kept or not, each with
 * the job id it names when it names one: the modern list items, or the distinct
 * job ids the legacy layouts put on their links (whichever layout shows more).
 * The walk judges progress on these, so a card the parsers drop is still progress.
 * @param {string} html
 * @returns {{ id: string | null, html: string }[]}
 */
export function resultCards(html) {
  if (typeof html !== 'string') return [];
  const modern = html.split(/<li class="search-results-list__item/).slice(1)
    .map((raw) => {
      // The item's own markup only: the split leaves everything after it in its block.
      const open = raw.indexOf('>') + 1;
      const card = raw.slice(0, open) + elementContent(raw, 'li', open);
      // Never "the first href": a link every card carries (saved jobs, share)
      // would give all of them one id. No posting link = no id, and the walk
      // keys the card by its content.
      return { id: card.match(/data-job-id="([^"]+)"/i)?.[1] ?? card.match(MODERN_LINK_RE)?.[1] ?? null, html: card };
    });
  const legacy = [...new Set([...html.matchAll(/data-job-id="([^"]+)"/gi)].map((m) => m[1]))].map((id) => ({ id, html: '' }));
  return modern.length >= legacy.length ? modern : legacy;
}

/**
 * Parse one search-results page (or results fragment) into raw
 * {id, title, url, location} records. Tries the modern markup first so existing
 * tenants keep their exact behavior, then falls back to the legacy markup.
 * @param {string} html @param {string} origin
 */
export function parseResults(html, origin) {
  const modern = parseModernResults(html, origin);
  return modern.length ? modern : parseLegacyResults(html, origin);
}

/**
 * Parse the MODERN `search-results-list__item` markup.
 * @param {string} html @param {string} origin
 */
export function parseModernResults(html, origin) {
  if (typeof html !== 'string') return [];
  const out = [];
  const seen = new Set();
  // Split on the stable generic list-item class; slice(0) is the page head.
  const blocks = html.split(/<li class="search-results-list__item/).slice(1);
  for (const raw of blocks) {
    // The split leaves everything after this item in its block, so cut it at the
    // item's own </li>: the location fallback below must not read the next markup.
    const block = elementContent(raw, 'li', raw.indexOf('>') + 1);
    const link = block.match(MODERN_LINK_RE);
    if (!link) continue;
    const href = decodeEntities(link[1]);
    const dataIdM = block.match(/data-job-id="([^"]+)"/);
    const hrefIds = [...href.matchAll(/\/(\d+)(?=[/?#]|$)/g)];
    const id = dataIdM ? dataIdM[1] : (hrefIds.length ? hrefIds[hrefIds.length - 1][1] : href);
    if (seen.has(id)) continue;
    // A title element inside the link keeps the location span beside it
    // (careers.loreal.com) out of the title.
    const title = titleElementText(link[2]) ?? clean(link[2]);
    if (!title) continue;
    const url = resolvePostingUrl(href, origin);
    if (!url) continue;
    // `__job-info--location` is the classic markup; careers.loreal.com puts the
    // location in `<span class="… job-location">` instead.
    const locM = block.match(/__job-info--location[\s\S]*?<span>([\s\S]*?)<\/span>/)
      || block.match(LEGACY_LOCATION_RE);
    seen.add(id);
    out.push({ id, title, url, location: locM ? clean(locM[1]) : '' });
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'radancy',

  detect() {
    // Branded hosts carry no stable Radancy token in the URL — wire explicitly
    // with `provider: radancy`. No auto-detection.
    return null;
  },

  /**
   * Date one posting from its page's JSON-LD `datePosted`; the list has none.
   * A failed read or a page without the field leaves the job undated.
   */
  async enrichDate(job, ctx) {
    const html = await fetchTextWithRetry(ctx, job.url, { headers: { accept: 'text/html' }, redirect: 'error' });
    const ts = postedAtFromJsonLd(html);
    if (ts !== undefined) job.postedAt = ts;
  },

  async fetch(entry, ctx) {
    const listUrl = resolveListUrl(entry);
    if (!listUrl) throw new Error(`radancy: cannot resolve search-jobs URL for ${entry.name}`);
    const origin = new URL(listUrl).origin;

    // ctx.maxPages is set only by verify-portals.mjs's bounded liveness probe
    // (never during a real scan); paginate() bounds the walk by it, silently.
    // While probing, any ctx.fetch* rejection must propagate unwrapped instead
    // of being absorbed into the normal partial-result handling (MUST):
    // verify-portals identifies its own budget-exhaustion sentinel,
    // ProbePageBudgetReached, by `instanceof`, and reads it as "endpoint live,
    // count unknown". Reference: providers/vdab.mjs.
    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
    // Proof of life across BOTH transports: any resolved request — including a
    // fragment 200 that parses to zero rows — proves the tenant is reachable,
    // so a later HTML page-1 failure must not read as "unreachable".
    let succeededOnce = false;
    /** @param {any[]} rows */
    const toJobs = (rows) => rows.map((row) => ({ title: row.title, url: row.url, company: entry.name, location: row.location }));
    /**
     * A page shorter than page 1 is the board's last. Fullness counts the
     * cards the source sent (countResultCards), so one malformed card does
     * not make a full page look short. Page 1 sets the size and cannot itself
     * be judged short (a tenant may clamp RecordsPerPage), so it always asks
     * for page 2; an empty or repeated page then ends the walk.
     * @param {number} page @param {number} cards @param {{size: number}} learned
     */
    const nextAfter = (page, cards, learned) => {
      if (page === 1) learned.size = cards;
      return page > 1 && cards < learned.size ? null : page + 1;
    };
    /**
     * One results page as the walk sees it. Cards that are present but none of
     * which parse is a markup change, never an empty page; an empty page at
     * the documented result window, on a board claiming more, is the source
     * refusing to page further.
     * @param {string} html @param {number} page @param {{size: number}} learned
     */
    const toPage = (html, page, learned) => {
      const cards = resultCards(html);
      const rows = cards.length ? parseResults(html, origin) : [];
      if (cards.length > 0 && rows.length === 0) {
        throw malformedPage(`radancy: page ${page} of ${entry.name} carries ${cards.length} result cards but none could be parsed — the results markup changed`);
      }
      if (cards.length === 0 && page > 1 && (page - 1) * learned.size === RESULT_WINDOW) {
        const claimed = readFragmentTotals(html).totalResults ?? learned.claimed;
        if (claimed !== null && claimed !== undefined && claimed > RESULT_WINDOW) {
          throw Object.assign(new Error(`radancy: ${entry.name} serves no results past offset ${RESULT_WINDOW} while claiming ${claimed}`), {
            walkReason: 'source-window',
            walkDetail: `the tenant's search serves no results past offset ${RESULT_WINDOW} (it claims ${claimed}); the rest of the board cannot be paged`,
          });
        }
      }
      if (page === 1) learned.claimed = readFragmentTotals(html).totalResults;
      return { items: rows, rows: cards, next: nextAfter(page, cards.length, learned) };
    };

    // ── Preferred transport: the JSON results fragment ───────────────────────
    // Tried first because on legacy-markup tenants the ?p=N HTML page carries a
    // multi-megabyte facet blob per page (see the transport note up top). A
    // page-1 failure here — non-JSON, no results, endpoint absent — falls
    // through to the HTML walk below, so tenants without this endpoint are
    // unaffected.
    if (typeof ctx.fetchJson === 'function') {
      const learned = { size: 0, claimed: /** @type {number | null} */ (null) };
      let walk = null;
      try {
        walk = await paginate(ctx, entry, {
          start: 1,
          idOf: (row) => row.id,
          rowId: (card) => card.id,
          delayMs: PAGE_DELAY_MS,
          fetchPage: async (page) => {
            const json = await fetchJsonWithRetry(ctx, buildFragmentUrl(listUrl, page), {
              redirect: 'error',
              headers: { accept: 'application/json', 'x-requested-with': 'XMLHttpRequest' },
            });
            // A STRING `results` — even one that parses to zero rows, which
            // is what a genuine last page looks like live (Walgreens' own
            // past-the-end page answers hasJobs:false with a non-empty shell
            // string that simply contains no job rows) — is the only form the
            // documented "no more jobs" signal takes. A missing, null, or
            // wrong-typed `results` is a malformed response, not an empty
            // page: coercing it to [] would end the walk early exactly like a
            // real empty page does, with no error raised. On page 1 it also
            // leaves succeededOnce false, so a failing HTML fallback still
            // surfaces it instead of returning [].
            if (typeof json?.results !== 'string') {
              throw malformedPage(`radancy: unexpected fragment response shape at page ${page} (results is not a string)`);
            }
            // A clean, structured empty page is the natural end even when it
            // lands well short of the reported totals, except at the result
            // window (RESULT_WINDOW): there it is the source's refusal, and
            // TalentBrew's fragment API exposes no documented facet split to
            // route around it, so it is reported as 'source-window'.
            const read = toPage(json.results, page, learned);
            succeededOnce = true; // only once the page could be read
            return read;
          },
        });
      } catch (err) {
        if (probing) throw err; // propagate ProbePageBudgetReached (or any rejection) unwrapped
        // fall through to the HTML transport
      }
      if (walk && walk.items.length) {
        if (walk.error) {
          console.error(`⚠️  radancy: ${entry.name} page ${walk.pages + 1} failed (${walk.items.length} jobs read): ${/** @type {any} */ (walk.error)?.message}`);
        }
        return reportWalks(toJobs(walk.items), 'radancy', entry.name, [walk.truncated]);
      }
    }

    // A page-1 failure on the fallback transport — when NO request on either
    // transport ever resolved — means the board is unreachable, not empty:
    // THROW so scan/portal-health record a failure instead of "live but empty"
    // (meituan/tencent idiom). A resolved fragment request above, or a mid-scan
    // failure here, keeps partials instead.
    const learned = { size: 0, claimed: /** @type {number | null} */ (null) };
    let walk;
    try {
      walk = await paginate(ctx, entry, {
        start: 1,
        idOf: (row) => row.id,
        rowId: (card) => card.id,
        delayMs: PAGE_DELAY_MS,
        fetchPage: async (page) => {
          const html = await fetchTextWithRetry(ctx, `${listUrl}?p=${page}`, { redirect: 'error', headers: { accept: 'text/html' } });
          // Past the last page the site returns no rows; a server that clamps
          // ?p= to the last page repeats ids already seen. Both end the walk.
          const read = toPage(html, page, learned);
          succeededOnce = true;
          return read;
        },
      });
    } catch (err) {
      if (probing || !succeededOnce) throw err; // propagate ProbePageBudgetReached (or any rejection) unwrapped
      // The fragment answered but the HTML page 1 failed: reachable, nothing read.
      return markTruncated([], 'fetch-error', { fetched: 0 });
    }
    return reportWalks(toJobs(walk.items), 'radancy', entry.name, [walk.truncated]);
  },
};
