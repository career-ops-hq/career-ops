// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { coerceId } from './_ids.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

// Google provider — Google Careers is server-rendered, so the results page HTML
// contains every job link:
//   GET https://www.google.com/about/careers/applications/jobs/results/?q=<kw>&location=United%20States&sort_by=date
//   -> HTML with one card per posting, closed by <a href="jobs/results/{id}-{slug}">
// No JSON API and no XHR (data is in the document), so we run phrase queries and
// let scan.mjs's title filter cut.
//
// Each card carries the posting's real title (<h3>) and an "Employer | location;
// location; +2 more" line. The EMPLOYER is not always Google: the same results
// list YouTube, DeepMind and other Alphabet companies' postings, so the card's
// employer is the company, not the portals.yml entry name (CodeRabbit, #4078).
// A card without that markup falls back to the entry name, the link's
// aria-label or slug for the title, and a blank location.
//
// PAGINATION. The results are paged with a 1-based `page` query parameter
// (omitted on page 1), 20 cards per full page, newest first under
// `sort_by=date`. Until 2026-11-08 this provider read only the first page,
// because `google.com/robots.txt` disallows the `page=` results URLs; rule 6 of
// the Source Indexing Policy stopped treating robots.txt as a gate (#6691,
// #6694), so the walk now continues page by page. A query ends on the first
// empty page, a page that repeats one already seen in the same walk, or a short
// page (fewer than a full page of cards), and is otherwise bounded by
// `max_pages` per query (default DEFAULT_MAX_PAGES, hard ceiling MAX_PAGES_CAP).
//
// POSTED DATE. The cards show no date, but the same document carries the
// results as data in an inline
//   AF_initDataCallback({key: 'ds:N', hash: '…', data: <JSON>, sideChannel: {}});
// block whose data is [jobs[], <unused>, total, pageSize], each job an array
// with [0] the numeric id (the one in the card's link) and [12]
// [postedEpochSeconds, nanos]. Observed live 2026-11-23: key 'ds:1', every card
// on the page matched a row by id. The block is found by SHAPE, not by key, and
// is only a date lookup: the cards stay the source of every job, so a missing or
// changed block just leaves `postedAt` absent (read as "unknown", never "stale")
// instead of blanking the board.
//
// Config (portals.yml):
//   provider: google
//   google:
//     location: "United States"      # optional
//     queries: ["business strategy", "business operations", ...]
//   max_pages: 10                     # optional, per query
//
// FULL BOARD (opt-in, `google: { full_board: true }`). The query walk reads
// only what the queries match, and nothing reports the titles it never
// matched (#7315). The same results page with NO `q` lists the whole board,
// newest first, with the full card on every posting (3,127 worldwide, 1,799
// under location=United States on 2026-11-19). full_board walks that one
// unqueried listing instead of the queries, so every row carries the real
// title, employer and locations the scan's title, location and blacklist
// filters need. `location` still applies; `queries` is not used. The walk has
// its own page budget (FULL_BOARD_DEFAULT_MAX_PAGES, ceiling
// FULL_BOARD_MAX_PAGES_CAP, `max_pages` overrides) because one listing of
// the whole board needs far more pages than one query; hitting it marks the
// board partial ('page-cap') like any other cap.
//   google:
//     full_board: true
//     location: "United States"      # optional

// FEED (opt-in, `google: { feed: true }`, #8160). Google publishes every open
// posting in one public file, no login and no CAPTCHA:
//   GET https://www.google.com/about/careers/applications/jobs/feed.xml
// Each <job> carries jobid, published, title, description (entity-escaped HTML),
// url, employer (Google / DeepMind / YouTube) and structured <location>s. One
// request replaces the ~78-page full_board walk (measured 2026-11-30: ~0.8 s vs
// ~50 s, 17 MB of XML vs 111 MB of HTML) and every row carries its description,
// so content_filter, level_filter, visa_filter and content rescue have text to
// read instead of passing on empty. The feed is global; `location` filters it
// client-side. A feed that is not the jobs file, is cut off, or parses to fewer
// than FEED_MIN_JOBS postings is an error, never a silent empty board. The
// results-page walk and full_board stay as they are.
//   google:
//     feed: true
//     location: "United States"      # optional; queries and full_board are unused

const BASE = 'https://www.google.com/about/careers/applications/jobs/results/';
const FEED_URL = 'https://www.google.com/about/careers/applications/jobs/feed.xml';
// ~2,860 postings worldwide on 2026-11-30; far below that means a changed format.
const FEED_MIN_JOBS = 1000;
// The feed was 17 MB on 2026-11-30; the default 10 MB body cap would refuse it.
const FEED_MAX_BYTES = 64 * 1024 * 1024;
const FEED_TIMEOUT_MS = 60_000;
const FEED_COMPANY = { google: 'Google', deepmind: 'Google DeepMind', youtube: 'YouTube' };
// A full results page carries 20 cards; a shorter page is the last one for that
// query. Observed live 2026-11-08.
const PAGE_SIZE = 20;
const DEFAULT_MAX_PAGES = 10; // 200 postings per query
const MAX_PAGES_CAP = 50; // hard ceiling even for a max_pages override
// full_board walks one unqueried listing of the whole board: 200 pages is
// 4,000 postings, room over the 3,127 seen worldwide on 2026-11-19.
const FULL_BOARD_DEFAULT_MAX_PAGES = 200;
const FULL_BOARD_MAX_PAGES_CAP = 300;
const INTER_PAGE_DELAY_MS = 400;
// The anchor that closes each card; the markup since the previous anchor is that
// card. Google serves the href relative ("jobs/results/…"); a path prefix is
// tolerated, and the URL is rebuilt from BASE either way. It accepts the same
// quoting as POSTING_LINK_RE, and the slug is optional, so every posting link
// the page is counted for is one the parser can read (#7320 review).
const ANCHOR_RE = /<a\b[^>]*?\bhref\s*=\s*["']?(?:[^"'\s>]*\/)?jobs\/results\/(\d+)(?:-([^"'\s>?#/]*))?[^>]*>/gi;
// Any link to a posting under jobs/results/, whatever its quoting or ID shape.
// It counts the postings a page links to before ANCHOR_RE filters them, so a
// card the parser cannot read still counts toward a full page (#7320 review).
// The bare listing link ("jobs/results/?…") has no path segment and is skipped.
const POSTING_LINK_RE = /\bhref\s*=\s*["']?(?:[^"'\s>]*\/)?jobs\/results\/([^"'\s>?#/]+)/gi;
const H3_RE = /<h3\b[^>]*>([^<]+)<\/h3>/g;
const EMPLOYER_LINE_RE = /<p class="l103df">([\s\S]*?)<\/p>/g;
const ARIA_TITLE_RE = /\baria-label="Learn more about ([^"]+)"/;
// "+2 more" is Google collapsing the rest of the list, not a place.
const MORE_RE = /^\+\d+ more$/;
// The start of each inline data block; its JSON runs to a later ", sideChannel:".
const CALLBACK_START_RE = /AF_initDataCallback\(\{key:\s*'[^']*',\s*hash:\s*'[^']*',\s*data:/g;
const SIDE_CHANNEL_RE = /,\s*sideChannel:/g;
// Job descriptions ride in the block, so ", sideChannel:" (or the text
// "AF_initDataCallback(") can also occur inside a JSON string. No text is
// trusted as a boundary: each later ", sideChannel:" is tried as the end until
// the JSON parses, up to this many.
const MAX_BLOCK_END_TRIES = 20;
// A posted epoch before 2000 is a misread field, not a date: emitting it would
// make max_posting_age_days drop a live posting as stale. One more than a day in
// the future is a misread too (milliseconds read as seconds, say).
const MIN_POSTED_EPOCH_S = 946684800;
const MAX_POSTED_SKEW_S = 86_400;
const DEFAULT_QUERIES = [
  'business strategy', 'business operations', 'strategy and operations',
  'corporate development', 'financial planning',
];

function getConfig(entry) {
  const c = entry.google || {};
  const queries = Array.isArray(c.queries) && c.queries.length ? c.queries : DEFAULT_QUERIES;
  return { location: c.location || 'United States', queries };
}

/** @param {any} entry @returns {boolean} */
function isFullBoard(entry) {
  return entry?.google?.full_board === true;
}

/** @param {any} entry @returns {number} */
export function resolveMaxPages(entry) {
  const full = isFullBoard(entry);
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, full ? FULL_BOARD_MAX_PAGES_CAP : MAX_PAGES_CAP);
  return full ? FULL_BOARD_DEFAULT_MAX_PAGES : DEFAULT_MAX_PAGES;
}

function titleFromSlug(slug) {
  return slug.replace(/-/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// Card text goes through the shared pipeline, never a local strip-then-decode:
// stripping tags before decoding lets "&lt;script&gt;" come back out as a live
// "<script>" (CodeQL js/incomplete-multi-character-sanitization on #4078).
const text = (/** @type {string} */ s) => htmlToText(s);

/** Last match of a global regex in `s`, or null. */
function lastMatch(/** @type {RegExp} */ re, /** @type {string} */ s) {
  let last = null;
  for (const m of s.matchAll(re)) last = m;
  return last;
}

/**
 * Parse one results page into its cards.
 *
 * @param {string} html
 * @returns {{id: string, slug: string, title: string, employer: string, locations: string[]}[]}
 */
export function parseResultsPage(html) {
  const cards = [];
  let prevEnd = 0;
  for (const a of String(html).matchAll(ANCHOR_RE)) {
    const [tag, id, slug = ''] = a;
    const card = html.slice(prevEnd, a.index);
    prevEnd = /** @type {number} */ (a.index) + tag.length;
    const h3 = lastMatch(H3_RE, card);
    const aria = tag.match(ARIA_TITLE_RE);
    const title = (h3 && text(h3[1])) || (aria && text(aria[1])) || titleFromSlug(slug);
    // No title anywhere: not a row the scan's filters can judge. Leave it out,
    // and the walk counts it as an unread posting.
    if (!title) continue;
    const line = lastMatch(EMPLOYER_LINE_RE, card);
    let employer = '';
    let locations = [];
    if (line) {
      const sep = line[1].indexOf('|');
      if (sep !== -1) {
        employer = text(line[1].slice(0, sep));
        locations = text(line[1].slice(sep + 1)).split(';').map((l) => l.trim()).filter((l) => l && !MORE_RE.test(l));
      }
    }
    cards.push({ id, slug, title, employer, locations });
  }
  return cards;
}

/**
 * The distinct postings a results page links to, before card parsing drops
 * any. Keyed by the numeric ID when the path starts with one, the same key
 * the parsed cards use, so the two can be compared.
 *
 * @param {string} html
 * @returns {Set<string>}
 */
export function postingLinkIds(html) {
  const ids = new Set();
  for (const m of String(html).matchAll(POSTING_LINK_RE)) ids.add(/^\d+/.exec(m[1])?.[0] ?? m[1]);
  return ids;
}

/**
 * Count the distinct postings a results page links to, before card parsing.
 *
 * @param {string} html
 * @returns {number}
 */
export function countPostingLinks(html) {
  return postingLinkIds(html).size;
}

/**
 * Map each job id on a results page to its posted date (epoch ms), read from the
 * page's inline AF_initDataCallback data block. Never throws: a page without a
 * recognizable block, or a row without a usable date, contributes nothing.
 *
 * @param {string} html
 * @param {number} [nowMs] clock for the future-date bound (tests pin it)
 * @returns {Map<string, number>}
 */
export function parsePostedDates(html, nowMs = Date.now()) {
  const page = String(html);
  const maxEpochS = nowMs / 1000 + MAX_POSTED_SKEW_S;
  const dates = new Map();
  for (const start of page.matchAll(CALLBACK_START_RE)) {
    const from = /** @type {number} */ (start.index) + start[0].length;
    const ends = new RegExp(SIDE_CHANNEL_RE.source, 'g');
    ends.lastIndex = from;
    let data;
    for (let tries = 0, end; tries < MAX_BLOCK_END_TRIES && (end = ends.exec(page)); tries++) {
      try { data = JSON.parse(page.slice(from, end.index)); break; } catch { /* try the next end */ }
    }
    if (!Array.isArray(data) || !Array.isArray(data[0]) || typeof data[2] !== 'number') continue;
    for (const row of data[0]) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !/^\d+$/.test(row[0])) continue;
      const raw = Array.isArray(row[12]) ? row[12][0] : undefined;
      // An int64 may be serialized as a digit string.
      const posted = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
      if (typeof posted !== 'number' || !Number.isFinite(posted)) continue;
      if (posted < MIN_POSTED_EPOCH_S || posted > maxEpochS) continue;
      dates.set(row[0], Math.round(posted * 1000));
    }
    if (dates.size > 0) break;
  }
  return dates;
}

/** @param {any} entry @returns {boolean} */
function isFeed(entry) {
  return entry?.google?.feed === true;
}

/** Inner text of the first <tag>…</tag> in `block` (empty for a missing or self-closed tag). */
function feedTag(/** @type {string} */ block, /** @type {string} */ tag) {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block);
  return m ? m[1] : '';
}

// The feed XML-escapes text once, and some titles are escaped twice
// ("T&amp;amp;I"), so a title is decoded twice and then flattened.
const feedText = (/** @type {string} */ s) => decodeEntities(decodeEntities(s)).replace(/\s+/g, ' ').trim();

/**
 * The structured places of one <job>: [{city, state, country}], blanks dropped.
 * @param {string} block
 */
function feedPlaces(block) {
  const places = [];
  for (const m of block.matchAll(/<location>([\s\S]*?)<\/location>/g)) {
    const city = feedText(feedTag(m[1], 'city'));
    const state = feedText(feedTag(m[1], 'state'));
    const country = feedText(feedTag(m[1], 'country'));
    if (city || state || country) places.push({ city, state, country });
  }
  return places;
}

// The feed names the country "USA" / "UK"; a portals.yml location is written the
// way the results page spells it ("United States").
const COUNTRY_ALIASES = new Map([
  ['united states', 'usa'], ['united states of america', 'usa'], ['us', 'usa'], ['u.s.', 'usa'], ['america', 'usa'],
  ['united kingdom', 'uk'], ['great britain', 'uk'], ['gb', 'uk'],
]);
const norm = (/** @type {string} */ s) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Does a posting sit in `location`? Matched client-side, since the feed is
 * global: the wanted place equals a posting's country (aliases applied), state,
 * city or "City, State, Country" line. An empty `location` keeps everything.
 *
 * @param {{city: string, state: string, country: string}[]} places
 * @param {string} location
 */
export function feedMatchesLocation(places, location) {
  const want = norm(String(location ?? ''));
  if (!want) return true;
  const wantCountry = COUNTRY_ALIASES.get(want) ?? want;
  return places.some((p) => {
    const country = norm(p.country);
    const full = norm([p.city, p.state, p.country].filter(Boolean).join(', '));
    return country === wantCountry || norm(p.state) === want || norm(p.city) === want || full === want;
  });
}

/**
 * Parse the whole feed into rows. Throws when the body is not the jobs feed, is
 * cut off, or parses to fewer than FEED_MIN_JOBS postings, so a changed or
 * truncated feed never reads as an empty board. A single malformed <job> (no
 * numeric jobid, no title) is skipped.
 *
 * @param {string} xml
 * @param {{minJobs?: number}} [opts]
 * @returns {{jobId: string, identityId?: string, title: string, url: string, company: string, location: string, locations: string[], postedAt?: number, description: string, places: {city: string, state: string, country: string}[]}[]}
 */
export function parseFeed(xml, { minJobs = FEED_MIN_JOBS } = {}) {
  const body = String(xml ?? '');
  if (!/<jobs[\s>]/.test(body.slice(0, 2000))) throw new Error('google: response is not the jobs feed (no <jobs> root)');
  if (!/<\/jobs>\s*$/.test(body)) throw new Error('google: feed truncated (no closing </jobs>)');
  // Every <job> must close before the next opens. A lazy match over a feed with a
  // missing </job> would run into the next posting and pair one posting's id with
  // another's title, and the sanity floor would not notice.
  const opens = body.match(/<job>/g)?.length ?? 0;
  const closes = body.match(/<\/job>/g)?.length ?? 0;
  if (opens !== closes) {
    throw new Error(`google: malformed feed — ${opens} <job> opening tag(s) but ${closes} closing tag(s)`);
  }
  const out = [];
  for (const m of body.matchAll(/<job>([\s\S]*?)<\/job>/g)) {
    const block = m[1];
    if (block.includes('<job>')) throw new Error('google: malformed feed — a <job> opens before the previous one closes');
    const rawJobId = feedTag(block, 'jobid');
    const jobId = rawJobId.trim();
    const title = feedText(feedTag(block, 'title'));
    if (!/^\d+$/.test(jobId) || !title) continue;
    const employer = feedText(feedTag(block, 'employer'));
    const places = feedPlaces(block);
    const locations = places.map((p) => [p.city, p.state, p.country].filter(Boolean).join(', ')).filter(Boolean);
    const posted = Date.parse(feedTag(block, 'published').trim());
    out.push({
      jobId,
      // The row is read from the trimmed id, but a posting identity is never built
      // from a changed value: a padded id leaves it off and the row falls back to URL dedup.
      identityId: rawJobId === jobId ? jobId : undefined,
      title,
      url: `${BASE}${jobId}`,
      company: FEED_COMPANY[employer.toLowerCase()] || employer || 'Google',
      location: locations.join('; '),
      locations,
      ...(Number.isNaN(posted) ? {} : { postedAt: posted }),
      // Entity-escaped HTML: one XML decode here, then htmlToText strips tags and decodes again.
      description: htmlToText(decodeEntities(feedTag(block, 'description'))),
      places,
    });
  }
  if (out.length < minJobs) {
    throw new Error(`google: parsed ${out.length} jobs from the feed, expected at least ${minJobs} — the feed format may have changed`);
  }
  return out;
}

/** @param {any} entry @param {any} ctx */
async function fetchFeed(entry, ctx) {
  const { location } = getConfig(entry);
  // One request, so a liveness probe (ctx.maxPages) needs no special cap, and a
  // rejection propagates as it is: there is no page walk to keep a partial board from.
  const xml = await fetchTextWithRetry(ctx, FEED_URL, { redirect: 'error', maxBytes: FEED_MAX_BYTES, timeoutMs: FEED_TIMEOUT_MS });
  return parseFeed(xml)
    .filter((r) => feedMatchesLocation(r.places, location))
    .map((r) => ({
      title: r.title,
      url: r.url,
      company: r.company,
      location: r.location,
      ...(r.locations.length > 0 ? { locations: r.locations } : {}),
      ...(r.postedAt !== undefined ? { postedAt: r.postedAt } : {}),
      ...(r.description ? { description: r.description } : {}),
      ...(coerceId(r.jobId) ? { externalId: /** @type {string} */ (coerceId(r.jobId)) } : {}),
      // jobid is the feed's own posting id (digits only, checked in parseFeed; the
      // ids exceed 2^53, so it stays a string). One fixed board, so the slug is the provider id.
      ...(r.identityId ? { listingIdentity: { ats_provider: 'google', board_slug: 'google', posting_id: r.identityId } } : {}),
    }));
}

/** @type {Provider} */

export default {
  id: 'google',

  detect(entry) {
    return entry.google ? { url: BASE } : null;
  },

  async fetch(entry, ctx) {
    if (isFeed(entry)) return fetchFeed(entry, ctx);
    const full = isFullBoard(entry);
    const { location, queries: configured } = getConfig(entry);
    // full_board: one unqueried walk of the whole listing (q omitted).
    const queries = full ? [''] : configured;
    // `ctx.maxPages` means verify-portals is probing, not scanning: walk one
    // query and one page, so a liveness check costs one request instead of
    // queries x pages (providers/ADDING_A_PROVIDER.md).
    const ctxMaxPages = Number(/** @type {any} */ (ctx)?.maxPages);
    const probing = ctxMaxPages > 0;
    const entryMaxPages = resolveMaxPages(entry);
    const maxPages = probing ? Math.min(entryMaxPages, Math.max(1, Math.floor(ctxMaxPages))) : entryMaxPages;
    const queriesToRun = probing ? queries.slice(0, 1) : queries;

    const byId = new Map();
    let requestsMade = 0;
    let truncated = false;
    let fetchFailed = false;
    let unparsablePage = false;
    // Posting IDs a page linked to that no card has returned yet. A later page
    // or query that returns one takes it off; any left at the end are missing.
    const unreadIds = new Set();
    let unrestrictedPageReturned = false;
    let firstPageFailures = 0;
    let firstPageError;

    for (const q of queriesToRun) {
      // IDs seen in THIS query's walk: a page that adds none is Google
      // re-serving an earlier page past the end, so the walk for this query
      // stops — but a later query whose first page overlaps an earlier query
      // still walks its own deeper pages (ADDING_A_PROVIDER.md).
      const seenThisQuery = new Set();
      for (let page = 1; page <= maxPages; page++) {
        // URLSearchParams, not hand-built encodeURIComponent: q and location come from
        // portals.yml, and URLSearchParams never throws on a malformed string.
        const params = new URLSearchParams({ location: String(location), sort_by: 'date' });
        if (q !== '') params.set('q', String(q));
        if (page > 1) params.set('page', String(page));
        const url = `${BASE}?${params}`;
        if (requestsMade > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
        let html;
        try {
          html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
        } catch (err) {
          // While probing, a rejection propagates unwrapped (verify-portals needs it).
          // Track page-1 failures across all queries: if every query fails on page 1,
          // throw the first error (a total outage). Otherwise, keep the jobs collected
          // from successful queries, warn, and move to the next query.
          if (probing) throw err;
          fetchFailed = true;
          if (page === 1) {
            if (firstPageFailures === 0) firstPageError = err;
            firstPageFailures += 1;
          }
          const cause = err instanceof Error ? err.message : String(err);
          console.error(`⚠️  google: ${entry.name} stopped ${q === '' ? 'the full board' : `"${q}"`} at page ${page} (${byId.size} jobs so far): ${cause}`);
          break;
        }
        requestsMade += 1;
        if (!String(q).trim()) unrestrictedPageReturned = true;
        const cards = parseResultsPage(html);
        const postedDates = parsePostedDates(html);
        const linkIds = postingLinkIds(html);
        const postingLinks = linkIds.size;
        // Page 1 links to postings but no card parsed: the markup changed under
        // the parser. Returning [] would read as an empty board, so fail loudly
        // (ADDING_A_PROVIDER.md). A page with no posting links is a real empty.
        if (page === 1 && cards.length === 0 && postingLinks > 0) {
          throw new Error(`google: ${entry.name} page 1 links to ${postingLinks} posting(s) but no card could be parsed — the results markup may have changed`);
        }
        // The same on a later page: stop, but mark the result partial so the
        // scan does not read an early stop as the whole board.
        if (cards.length === 0 && postingLinks > 0) {
          unparsablePage = true;
          console.error(`⚠️  google: ${entry.name} stopped ${q === '' ? 'the full board' : `"${q}"`} at page ${page}: it links to ${postingLinks} posting(s) but no card could be parsed (${byId.size} jobs so far)`);
          break;
        }
        // Novelty is read from every posting the page links to, not only the
        // parsed cards, so a page whose one new posting failed to parse is not
        // mistaken for Google re-serving an earlier page.
        let newThisQuery = 0;
        for (const id of linkIds) {
          if (!seenThisQuery.has(id)) { seenThisQuery.add(id); newThisQuery += 1; }
        }
        for (const { id, slug, title, employer, locations } of cards) {
          const known = byId.get(id);
          if (known) {
            // Kept from an earlier query; a date this page has fills one it lacked.
            if (known.postedAt === undefined && postedDates.has(id)) known.postedAt = postedDates.get(id);
            continue;
          }
          byId.set(id, {
            title,
            url: slug ? `${BASE}${id}-${slug}` : `${BASE}${id}`,
            company: employer || entry.name,
            location: locations.join('; '),
            ...(locations.length > 0 ? { locations } : {}),
            ...(postedDates.has(id) ? { postedAt: /** @type {number} */ (postedDates.get(id)) } : {}),
            ...(coerceId(id) ? { externalId: /** @type {string} */ (coerceId(id)) } : {}),
          });
        }
        for (const id of unreadIds) if (byId.has(id)) unreadIds.delete(id);
        for (const id of linkIds) if (!byId.has(id)) unreadIds.add(id);
        // Stop at this query's last page: empty, re-served (no new posting
        // links), or short. "Short" counts every posting link on the page, not the parsed
        // cards, so one unparsable card on a full page does not end the walk.
        if (cards.length === 0 || newThisQuery === 0 || postingLinks < PAGE_SIZE) break;
        if (page === maxPages && !probing) truncated = true;
      }
    }
    if (firstPageFailures === queriesToRun.length && firstPageError) {
      throw firstPageError;
    }
    let jobs = [...byId.values()];
    // Cards but not one date: the inline data block moved or changed shape, so
    // max_posting_age_days has stopped applying to this board. Say so once.
    if (!probing && jobs.length > 0 && !jobs.some((j) => typeof j.postedAt === 'number')) {
      console.error(`⚠️  google: ${entry.name} returned ${jobs.length} jobs but no posting dates — the results page's data block may have changed, so max_posting_age_days cannot drop old Google postings`);
    }
    if (truncated) {
      console.error(full
        ? `⚠️  google: ${entry.name} hit the ${maxPages}-page cap on the full board (${jobs.length} postings read) — raise max_pages on this entry for more (up to ${FULL_BOARD_MAX_PAGES_CAP})`
        : `⚠️  google: ${entry.name} hit the ${maxPages}-page cap on at least one query — raise max_pages on this entry for more`);
      jobs = markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    if (unparsablePage) {
      jobs = markTruncated(jobs, 'unparsable-page', { fetched: jobs.length });
    }
    if (unreadIds.size > 0) {
      // Linked on a page, but no card on any page returned it: the walk went
      // on, but the result is not the whole board.
      console.error(`⚠️  google: ${entry.name} could not read ${unreadIds.size} linked posting(s) (${jobs.length} read)`);
      jobs = markTruncated(jobs, 'unread-postings', { fetched: jobs.length });
    }
    if (fetchFailed) {
      jobs = markTruncated(jobs, 'fetch-error', { fetched: jobs.length });
    }
    if (unrestrictedPageReturned) return jobs;
    return Object.assign(jobs, {
      queryScope: { config: 'google.queries', queries: queriesToRun.map(String).filter(q => q.trim()) },
    });
  },
};
