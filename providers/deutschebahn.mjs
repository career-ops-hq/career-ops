// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { decodeEntities } from './_html-entities.mjs';
import { fetchTextWithRetry } from './_http.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// Deutsche Bahn provider — single-company (pattern: ibm/dassault/rheinmetall).
// DB's postings live in an Avature tenant (jobs.deutschebahngroup.careers,
// which also hosts login and applications); db.jobs is the custom search
// front over them, and the two share job ids. db.jobs's search page exposes a
// server-rendered results endpoint that paginates over bare HTTP:
//
//   GET {origin}/service/search/de-de/{searchId}?query=&sort=pubExternalDate_tdt&itemsPerPage=1000&pageNum={N}
//
// A posting db.jobs can't render blanks any page that holds it: the page
// comes back as the results shell with neither hits nor a result count.
// Such a posting sorts first under `score` (an empty query) and under
// ascending publication date, and last under descending date, so the walk
// sorts newest-first (the order db.jobs's own Stellensuche link uses), which
// pushes it to the last page. A later page that comes back as that shell is
// reported as a partial read (the postings on it were not read), never as the
// end of the board.
//
// The order of postings that tie on the sort key (thousands share a
// publication date) differs from one request to the next, under every sort
// db.jobs offers, so consecutive pages overlap and skip postings at their
// boundaries. A large page keeps those boundaries rare: db.jobs doesn't cap
// the page size.
//
// {searchId} is the DB search-config id (5441588 at time of writing) — it's
// stable per portal, so we pin it via the api:/careers_url. Each result is:
//   <a href="/de-de/Suche/{slug}-{routeId}?jobId={jobId}" data-job-id="{jobId}" …>
//     <h3 class="m-search-hit__title"><span class="m-search-hit__title-text">{Title}</span>…</h3>
//     …<ul class="m-search-hit__items"><li …><i aria-label="Arbeitsort"></i> {City, Country} </li>…</ul>
//   </a>
// data-job-id is the dedup key; the href resolves to the public posting.
// Every results page also carries the total hit count:
//   <span class="result-count" data-count="3.596">3.596 Stellen</span>
// (German thousands separator; data-count="0" on a genuinely empty search).
//
// The board is large (thousands of postings, mostly rail operations) — rely on
// title/location filters. The walk ends only on proof the board is done
// (providers/_paginate.mjs): a short page, an empty page past the reported
// total, or a page of ids already seen. No page or job cap: an entry
// `max_pages` / `max_jobs` is an explicit sample, reported as a partial read.

const ITEMS_PER_PAGE = 1000; // see header: large pages keep tie-order drift rare
const PAGE_DELAY_MS = 150; // polite pacing between page requests
const PAGE_TIMEOUT_MS = 30_000; // a 1000-hit page is ~4MB and takes several seconds
const SORT = 'pubExternalDate_tdt'; // newest first; see header for why not `score`

/** @param {string} s */
function clean(s) {
  return decodeEntities(s.replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

// Resolve the search-config base from api:/careers_url. Accepts either a full
// /service/search/de-de/{id} URL, or any db.jobs URL that carries the numeric
// search id in its path; falls back to the well-known DB id.
/** @param {import('./_types.js').PortalEntry} entry */
export function resolveConfig(entry) {
  const raw = entry.api || entry.careers_url || '';
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.host.toLowerCase();
  if (host !== 'db.jobs' && !host.endsWith('.db.jobs')) return null;
  const idM = u.pathname.match(/\/service\/search\/de-de\/(\d+)/) || u.pathname.match(/\/(\d{6,})(?:[/?]|$)/);
  const searchId = idM ? idM[1] : '5441588';
  return {
    origin: u.origin,
    searchBase: `${u.origin}/service/search/de-de/${searchId}`,
  };
}

/**
 * Parse one search-results fragment into raw {id, title, url, location}.
 * @param {string} html @param {string} origin
 */
export function parseHits(html, origin) {
  if (typeof html !== 'string') return [];
  const out = [];
  const seen = new Set();
  // Each hit is an <a class="m-search-hit" href data-job-id> … </a>.
  const re = /<a\b[^>]*class="[^"]*m-search-hit\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const anchor = m[0];
    const inner = m[1];
    const hrefM = anchor.match(/href="([^"]+)"/);
    const idM = anchor.match(/data-job-id="([^"]+)"/);
    if (!hrefM) continue;
    const href = decodeEntities(hrefM[1]);
    const id = idM ? idM[1] : href;
    if (seen.has(id)) continue;
    const titleM = inner.match(/m-search-hit__title-text"[^>]*>([\s\S]*?)<\/span>/i);
    const title = titleM ? clean(titleM[1]) : '';
    if (!title) continue;
    // Location: the <li> whose icon is aria-label="Arbeitsort".
    const locM = inner.match(/aria-label="Arbeitsort"[^>]*><\/i>([\s\S]*?)<\/li>/i);
    let url;
    try {
      const parsed = new URL(href, origin);
      // Reject non-HTTP(S) schemes (e.g. javascript:, data:) embedded in scraped anchor hrefs.
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      url = parsed.href;
    } catch {
      continue;
    }
    seen.add(id);
    out.push({ id, title, url, location: locM ? clean(locM[1]) : '' });
  }
  return out;
}

/**
 * Number of hit anchors the page carries, before parseHits drops malformed
 * or repeated rows — the page size the source actually returned.
 * @param {string} html
 */
export function countHitAnchors(html) {
  return hitAnchors(html).length;
}

/**
 * Every hit anchor tag the page carries, before parseHits drops malformed or
 * repeated rows: the raw rows the walk judges progress and page size on.
 * @param {string} html
 * @returns {string[]}
 */
export function hitAnchors(html) {
  if (typeof html !== 'string') return [];
  return html.match(/<a\b[^>]*class="[^"]*m-search-hit\b[^"]*"[^>]*>/gi) || [];
}

/**
 * Total hit count from the results header, or null when the page has no
 * results section (the shell db.jobs renders for a page it can't render).
 * @param {string} html
 */
export function parseResultCount(html) {
  if (typeof html !== 'string') return null;
  const m = html.match(/class="result-count"[^>]*data-count="([\d.]+)"/);
  if (!m) return null;
  const n = Number(m[1].replace(/\./g, ''));
  return Number.isFinite(n) ? n : null;
}

/**
 * A page parseHits found nothing on must carry no posting-shaped link
 * (`?jobId={digits}`, the query every hit href ends in); one that does still
 * has postings the hit selector no longer matches. Applies to every page: on
 * a later page the results header always carries the board total, so this
 * is the only signal separating the end of the board from a markup change.
 * @param {string} html @param {string} url
 */
export function assertNoUnparsedHits(html, url) {
  if (!/href="[^"]*[?&](?:amp;)?jobId=\d+/.test(String(html ?? ''))) return;
  throw Object.assign(new Error(`deutschebahn: ${url} still contains posting links but no hit could be parsed — the listing markup changed`), { markupChanged: true });
}

/**
 * Number of distinct posting ids linked on the page (`?jobId={digits}`) that
 * no hit anchor carries — postings the hit selector misses on a page where it
 * still matches others (a hit variant with a different class). Every
 * posting link on a results page belongs to a hit anchor, so any surplus is
 * a selector gap.
 * @param {string} html
 */
export function countMissedPostingLinks(html) {
  if (typeof html !== 'string') return 0;
  const idOf = (s) => s.match(/[?&](?:amp;)?jobId=(\d+)/)?.[1];
  const hitIds = new Set();
  for (const a of html.match(/<a\b[^>]*class="[^"]*m-search-hit\b[^"]*"[^>]*>/gi) || []) {
    const id = idOf(a);
    if (id) hitIds.add(id);
  }
  const missed = new Set();
  for (const link of html.match(/href="[^"]*[?&](?:amp;)?jobId=\d+/g) || []) {
    const id = idOf(link);
    if (id && !hitIds.has(id)) missed.add(id);
  }
  return missed.size;
}

/**
 * A first page with no parsed hits is a genuinely empty board only when its
 * results header says data-count="0" and it carries no posting-shaped link. A
 * missing header (db.jobs rendered the results shell) or a
 * positive count (the hit markup changed) is a broken scan and throws, so it
 * never reads as "DB has no jobs".
 * @param {string} html @param {string} url
 */
export function assertEmptyFirstPage(html, url) {
  assertNoUnparsedHits(html, url);
  const count = parseResultCount(html);
  if (count === 0) return;
  if (count === null) throw new Error(`deutschebahn: ${url} rendered the results shell with no hits and no result count — db.jobs blanks a page holding a posting it can't render, or the search request is no longer served`);
  throw new Error(`deutschebahn: ${url} reports ${count} postings but no hit could be parsed — the listing markup changed`);
}

/** @type {Provider} */
export default {
  id: 'deutschebahn',

  detect(entry) {
    const url = entry.api || entry.careers_url || '';
    if (typeof url !== 'string') return null;
    return resolveConfig({ api: url }) ? { url } : null;
  },

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) throw new Error(`deutschebahn: cannot resolve db.jobs search id for ${entry.name}`);

    // verify-portals' and audit-portals' health probe sets ctx.maxPages (1): it
    // only needs to know the board answers, so it reads that many pages
    // (paginate() bounds it), each a multi-megabyte document, and a failed
    // page under a probe throws unwrapped (verify-portals reads
    // ProbePageBudgetReached by type).

    // Each page is a multi-megabyte HTML document; an occasional timeout/abort
    // on one is a transient blip, not a board failure — fetchTextWithRetry
    // absorbs it instead of failing the whole scan.
    /** @param {number} page */
    const fetchPage = async (page) => {
      const url = `${cfg.searchBase}?qli=true&query=&sort=${SORT}&itemsPerPage=${ITEMS_PER_PAGE}&pageNum=${page}`;
      const html = await fetchTextWithRetry(ctx, url, { headers: { accept: 'text/html' }, redirect: 'error', timeoutMs: PAGE_TIMEOUT_MS });
      const rows = parseHits(html, cfg.origin);
      const count = parseResultCount(html);
      if (rows.length === 0) {
        if (page === 0) {
          assertEmptyFirstPage(html, url);
          return { rows: [], items: [], next: null };
        }
        assertNoUnparsedHits(html, url);
        // A later page with no hits ends the board only when the source says
        // so: its results header carries the total and the page's offset is
        // past it. The results shell (no count: db.jobs blanks a page holding
        // a posting it can't render) or an empty page inside the reported
        // total means postings went unread: the walk is kept and reported
        // partial, never passed off as the whole board.
        if (count === null) {
          throw Object.assign(new Error(`deutschebahn: page ${page} rendered the results shell`), {
            walkReason: 'unrendered-page',
            walkDetail: `page ${page} came back as the results shell (no hits, no count): db.jobs blanks a page holding a posting it can't render, so that page's postings went unread`,
          });
        }
        if (page * ITEMS_PER_PAGE < count) {
          throw Object.assign(new Error(`deutschebahn: page ${page} empty inside the reported total ${count}`), {
            walkReason: 'source-reports-more',
            walkDetail: `page ${page} came back empty with ${count} postings reported`,
          });
        }
        return { rows: [], items: [], next: null }; // past the last page
      }
      // Postings the hit selector misses beside ones it matches: the parsed
      // rows stand (a partial gap is not a dead board), and the warning keeps
      // the gap from passing silently.
      const missed = countMissedPostingLinks(html);
      if (missed > 0) {
        console.warn(`deutschebahn: ${entry.name}: page ${page} links ${missed} posting(s) no hit anchor carries — the hit markup may have a new variant`);
      }
      // Progress and the short-page stop read the hit anchors the source
      // returned, never the parsed or post-dedup rows: tie-order drift can make
      // a full page repeat earlier parsed hits around a new untitled one while
      // later pages still hold unseen postings.
      const anchors = hitAnchors(html);
      return { rows: anchors, items: rows, next: anchors.length < ITEMS_PER_PAGE ? null : page + 1, ...(count === null ? {} : { total: count }) };
    };

    // A failed first page is a dead board and propagates; a later page that
    // exhausts its retries (or comes back blanked) keeps the pages already
    // collected, reported partial (fetch-error, unrendered-page or
    // source-reports-more) so scan.mjs logs it `partial`
    // instead of `reachable` (lib/board-truncation.mjs). Under a probe any
    // failure propagates unwrapped.
    const walk = await paginate(ctx, entry, {
      start: 0, fetchPage, idOf: (row) => row.id, delayMs: PAGE_DELAY_MS,
      rowId: (/** @type {string} */ anchor) => anchor.match(/[?&](?:amp;)?jobId=(\d+)/)?.[1],
    });
    // A markup change is a broken scan on any page, never a partial read.
    if (/** @type {any} */ (walk.error)?.markupChanged) throw walk.error;
    const jobs = walk.items.map((row) => ({ title: row.title, url: row.url, company: entry.name, location: row.location }));
    return reportWalks(jobs, 'deutschebahn', entry.name, [walk.truncated]);
  },
};
