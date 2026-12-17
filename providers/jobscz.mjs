// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// jobs.cz (Czechia) provider — keyword search over the public listing pages of
// Alma Career's jobs.cz portal. Wire in via a `job_boards` entry with
// `provider: jobscz`:
//
//   - name: Jobs.cz
//     provider: jobscz
//     enabled: true
//     jobscz:
//       # keywords optional: falls back to config/profile.yml's target_roles.
//       keywords: ["backend developer", "vývojář"]
//       location: praha   # optional; the site's own slug (praha, brno, …)
//     max_pages: 10       # optional sample per keyword; reported as a partial read
//
// Measured 2026-10-20:
//   - robots.txt: `User-agent: *` disallows /muj/ /asmt/ /api/ /iapi/
//     /status/ /translations/ /js/ /nabidky-podle-cv/ /session-log/; /prace/
//     is allowed. Only /prace/ listing pages are fetched here.
//   - Search URL: `https://www.jobs.cz/prace/?q%5B%5D=python`; a location is a
//     path segment (`/prace/praha/`), and an unknown slug answers 404.
//   - Words inside one `q[]` value are AND-matched; separate `q[]` values are
//     OR-matched. Each keyword is one `q[]` value and its own search, so every
//     keyword gets its own page window.
//   - 30 cards per page, `&page=N`. A page past the last 302-redirects to the
//     last page, which `redirect: 'error'` refuses.
//
// Pagination (providers/_paginate.mjs, one walk per keyword) ends only on the
// source's own proof: a short page, an empty page, a page of offers already
// seen, or the refused redirect a page past the last answers. The "Našli jsme
// N nabídek" count is never an end (it can shrink or overstate mid-walk), so a
// keyword whose offers fill the last page exactly costs one more request, the
// refused redirect. There is no page cap.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { resolveProfileKeywords } from './_profile-keywords.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const SEARCH_URL = 'https://www.jobs.cz/prace/';
const POSTING_URL_BASE = 'https://www.jobs.cz/rpd/';
const PAGE_SIZE = 30;
const INTER_PAGE_DELAY_MS = 1000;

const MONTHS = ['ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince'];

/**
 * @param {{ jobscz?: any }} entry
 * @returns {{ keywords: string[], location: string }}
 */
export function parseJobsCzConfig(entry) {
  const cfg = (entry && entry.jobscz) || {};
  const keywords = Array.isArray(cfg.keywords)
    ? cfg.keywords.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim())
    : [];
  const location = typeof cfg.location === 'string' ? cfg.location.trim() : '';
  return { keywords, location };
}

/**
 * @param {string} keyword
 * @param {number} page
 * @param {string} location
 * @returns {string}
 */
export function buildSearchUrl(keyword, page, location) {
  const path = location ? `${encodeURIComponent(location)}/` : '';
  return `${SEARCH_URL}${path}?q%5B%5D=${encodeURIComponent(keyword)}${page > 1 ? `&page=${page}` : ''}`;
}

/**
 * @param {string} text
 * @param {number} [nowMs]
 * @returns {number|undefined}
 */
export function parsePostedAt(text, nowMs = Date.now()) {
  const date = /^(\d{1,2})\.\s*(\p{L}+)$/u.exec(text);
  if (date) {
    const month = MONTHS.indexOf(date[2]);
    if (month === -1) return undefined;
    const year = new Date(nowMs).getFullYear();
    const ms = new Date(year, month, Number(date[1])).getTime();
    return ms > nowMs ? new Date(year - 1, month, Number(date[1])).getTime() : ms;
  }
  if (text === 'Přidáno dnes') return nowMs;
  if (text === 'Přidáno včera') return nowMs - 86_400_000;
  const ago = /^Aktualizováno před (\d+) (minut|hodin)/.exec(text);
  if (ago) return nowMs - Number(ago[1]) * (ago[2] === 'minut' ? 60_000 : 3_600_000);
  return undefined;
}

/** @param {string|undefined} html */
function cleanText(html) {
  return decodeEntities((html ?? '').replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/**
 * Every result card the page sent, parsed or not: the walk's progress rows.
 * @param {string} html
 * @returns {string[]}
 */
export function resultCards(html) {
  return String(html).split(/<article\s+class="SearchResultCard[^"]*"/).slice(1);
}

/**
 * @param {string} html
 * @param {number} [nowMs]
 * @returns {{ total: number, jobs: {title: string, url: string, company: string, location: string, postedAt?: number}[], cardCount?: number }}
 */
export function parseJobsCzPage(html, nowMs = Date.now()) {
  const cards = resultCards(html);
  const jobs = [];
  for (const card of cards) {
    const id = /data-jobad-id="(\d+)"/.exec(card)?.[1];
    const title = cleanText(/data-test-ad-title="([^"]*)"/.exec(card)?.[1]);
    const seg = id && safeEncodeURIComponent(id);
    if (!seg || !title) continue;
    const postedAt = parsePostedAt(cleanText(/data-test-ad-status="[^"]*"[^>]*>([^<]*)</.exec(card)?.[1]), nowMs);
    jobs.push({
      title,
      url: `${POSTING_URL_BASE}${seg}/`,
      company: cleanText(/<span translate="no">([\s\S]*?)<\/span>/.exec(card)?.[1]),
      location: cleanText(/data-test="serp-locality"[^>]*>([\s\S]*?)<\/li>/.exec(card)?.[1]),
      ...(postedAt === undefined ? {} : { postedAt }),
    });
  }

  const text = decodeEntities(html.replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag)));
  if (!cards.length) {
    if (text.includes('Nenašli jsme žádné nabídky')) return { total: 0, jobs: [] };
    throw new Error('jobscz: no result cards and no empty-result notice — page markup changed?');
  }
  const digits = /Našli jsme\s+([\d\s]+?)\s*nabíd/.exec(text)?.[1].replace(/\D/g, '');
  if (!digits) throw new Error('jobscz: result count not found — page markup changed?');
  // cardCount is what the source sent, before cards without an id or a title
  // are dropped: the page-fullness check reads it, not the jobs kept.
  return { total: Number(digits), jobs, cardCount: cards.length };
}

/**
 * True when `err` is a 3xx whose Location is an earlier page of the same
 * search as `requested`: what jobs.cz answers for a page past the last.
 * @param {any} err
 * @param {string} requested - the URL asked for.
 * @param {number} page - the page asked for.
 */
export function isRedirectToEarlierPage(err, requested, page) {
  const status = err?.status;
  if (typeof status !== 'number' || status < 300 || status >= 400 || typeof err?.location !== 'string') return false;
  let to;
  try {
    to = new URL(err.location, requested);
  } catch {
    return false;
  }
  const from = new URL(requested);
  if (to.origin !== from.origin || to.pathname !== from.pathname) return false;
  const query = (/** @type {URL} */ u) => JSON.stringify(u.searchParams.getAll('q[]'));
  if (query(to) !== query(from)) return false;
  const raw = to.searchParams.get('page');
  const target = raw === null ? 1 : /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(target) && target >= 1 && target < page;
}

/** @type {Provider} */
export default {
  id: 'jobscz',

  detect(entry) {
    return entry?.provider === 'jobscz' ? { url: SEARCH_URL } : null;
  },

  async fetch(entry, ctx) {
    let { keywords, location } = parseJobsCzConfig(entry);
    if (!keywords.length) keywords = resolveProfileKeywords();
    const entryName = entry?.name || '(unnamed)';
    if (!keywords.length) {
      throw new Error(`jobscz: entry "${entryName}" has no jobscz.keywords[] and no config/profile.yml target_roles to fall back to`);
    }

    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;

    /** @type {Map<string, any>} */
    const byUrl = new Map();
    const errors = [];
    // One entry per keyword walk, in order; the first partial one is reported.
    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
    const walks = [];

    for (const keyword of keywords) {
      /** @param {number} page */
      const fetchPage = async (page) => {
        const url = buildSearchUrl(keyword, page, location);
        let html;
        try {
          // A later page asks with redirect:'manual' (never followed): the 3xx
          // arrives with its Location, so the walk can tell the source's own
          // "no page N" answer from any other redirect.
          html = await fetchTextWithRetry(ctx, url, { redirect: page > 1 ? 'manual' : 'error' });
        } catch (err) {
          // A page past the last 302-redirects back to the last page of the same
          // search: the source's own "no page N" answer, so the keyword's walk is
          // complete. Any other redirect (an interstitial, another search) is a
          // failed page, reported partial.
          if (page > 1 && isRedirectToEarlierPage(err, url, page)) return { rows: [], items: [], next: null };
          throw err;
        }
        let parsed;
        try {
          parsed = parseJobsCzPage(html);
        } catch (err) {
          throw Object.assign(/** @type {Error} */ (err), { jobsczMarkup: true });
        }
        if (page === 1 && parsed.total > 0 && !parsed.jobs.length) {
          throw Object.assign(new Error(`jobscz: "${keyword}" reports ${parsed.total} offers but none parsed — page markup changed?`), { jobsczMarkup: true });
        }
        // A short page is the board's natural end, whatever page 1 reported (the
        // count can shrink mid-walk). Progress and fullness read every card the
        // source sent, before cards without an id or a title are dropped.
        const cards = resultCards(html);
        return { rows: cards, items: parsed.jobs, next: cards.length < PAGE_SIZE ? null : page + 1, total: parsed.total };
      };

      let walk;
      try {
        walk = await paginate(ctx, entry, {
          start: 1, fetchPage, idOf: (j) => j.url, delayMs: INTER_PAGE_DELAY_MS,
          rowId: (/** @type {string} */ card) => /data-jobad-id="(\d+)"/.exec(card)?.[1],
        });
      } catch (err) {
        // A page-1 failure (paginate rethrows it): a probe wants it unwrapped, and
        // a markup change fails the scan; any other failure skips the keyword.
        if (probing || /** @type {any} */ (err)?.jobsczMarkup) throw err;
        errors.push([keyword, (err && /** @type {Error} */ (err).message) || err]);
        walks.push({ reason: 'fetch-error', fetched: 0 });
        continue;
      }
      if (/** @type {any} */ (walk.error)?.jobsczMarkup) throw walk.error;
      if (walk.error) {
        console.error(`⚠️  jobscz: "${keyword}" page ${walk.pages + 1} failed (${/** @type {any} */ (walk.error)?.message ?? walk.error}) — kept ${walk.items.length} offers`);
      }
      for (const job of walk.items) {
        if (!byUrl.has(job.url)) byUrl.set(job.url, job);
      }
      walks.push(walk.truncated);
    }

    if (errors.length === keywords.length) {
      throw new Error(`jobscz: all ${keywords.length} keyword request(s) failed — "${errors[0][0]}": ${errors[0][1]}`);
    }
    for (const [keyword, message] of errors) {
      console.error(`⚠️  jobscz: "${keyword}" page 1 failed (${message}) — keyword skipped`);
    }

    const jobs = [...byUrl.values()];
    // Part of the board was never read: a keyword failed on page 1 while another
    // answered, a later page failed, or an entry max_pages / max_jobs sampled a
    // keyword. scan.mjs takes a board's health from the returned array, so the
    // result says so; unmarked, the board is logged reachable as if fully read.
    reportWalks(jobs, 'jobscz', entryName, walks);
    return jobs;
  },
};
