// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// MyCareersFuture provider — Singapore's national job bank, run by Workforce
// Singapore (WSG, a statutory board under the Ministry of Manpower). Same
// class as arbeitsagentur.mjs/vdab.mjs/jobbankca.mjs: a high-volume public
// employment service, no login, no API key — confirmed by a cold,
// unauthenticated POST (fetched 2026-08-21) against the same public search
// endpoint mycareersfuture.gov.sg's own frontend uses.
//
// Wire in via a `job_boards` entry with `provider: mycareersfuture` and a
// `mycareersfuture:` block:
//
//   - name: MyCareersFuture — Software Engineering
//     provider: mycareersfuture
//     mycareersfuture:
//       # keywords optional: falls back to config/profile.yml's target_roles
//       # (primary[] + archetypes[].name) when omitted, same as vdab.mjs.
//       keywords: ["software engineer", "backend developer"]
//     enabled: true
//
// PUBLIC API, NO AUTH. `www.mycareersfuture.gov.sg/robots.txt` (fetched
// 2026-08-21) allows everything and sets no Crawl-delay:
//   User-agent: *
//   Disallow:
// so unlike jobbankca.mjs's robots.txt-mandated 5s, no forced inter-request
// delay is added here.
//
// Pagination is controlled by the QUERY STRING `page` param, not the JSON
// body's `page` field — confirmed by execution: holding the query string's
// page fixed while varying only body.page returned identical results every
// time; varying the query string's page returned different jobs. The body's
// `page` key is still sent (mirrors the site's own frontend request shape),
// but must never be relied on to advance pages.
//
// `limit` (page size) is server-validated at <= 100 — a >100 request 400s
// with a clear "must be <= 100" message, confirmed by execution — so SIZE
// below is clamped to that ceiling.
//
// The self-identifying DEFAULT_USER_AGENT (from _http.mjs) is left as-is
// rather than swapped for BROWSER_LIKE_USER_AGENT: a live request carrying it
// verbatim returned 200 with no WAF friction, so there is no reason to
// impersonate a browser against a government API that already answers an
// honest bot identifier.

import { intInRange } from './_config-utils.mjs';
import { resolveProfileKeywords } from './_profile-keywords.mjs';
import { fetchJsonWithRetry } from './_http.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

// Per-request page size sent as `limit`, not a pagination end: the server
// rejects a larger one. Each keyword walk ends only on proof the search is
// done (providers/_paginate.mjs): a short or empty page, or a page of ids
// already seen. No page cap: an entry `max_pages` is an explicit sample per
// keyword, reported as a partial read.
const MAX_PAGE_SIZE = 100; // server-enforced ceiling, confirmed by execution

/**
 * Reads and sanitizes the entry's `mycareersfuture:` config block.
 * @param {{ mycareersfuture?: any }} entry
 * @returns {{ keywords: string[], size: number }}
 */
export function parseConfig(entry) {
  const cfg = (entry && entry.mycareersfuture) || {};
  const keywords = [...new Set(
    (Array.isArray(cfg.keywords) ? cfg.keywords : [])
      .filter((k) => typeof k === 'string' && k.trim())
      .map((k) => k.trim()),
  )];
  return {
    keywords,
    size: intInRange(cfg.size, MAX_PAGE_SIZE, 1, MAX_PAGE_SIZE),
  };
}

const TRUSTED_JOB_HOST = 'www.mycareersfuture.gov.sg';

/**
 * Cleans and host-locks a job detail URL straight from the API response —
 * defense in depth against the API ever returning (or being tricked into
 * returning) an off-host URL, the same discipline jobbankca.mjs applies to
 * its Atom `<link href>`.
 *
 * Requires the trusted host's exact default-port HTTPS origin with no
 * embedded credentials: `.hostname` alone already can't be fooled by a
 * `https://TRUSTED_JOB_HOST@evil.example/` userinfo trick (`.hostname`
 * extracts only the real host, `evil.example` there), but a URL carrying a
 * non-default port or `user:pass@` userinfo on the REAL host would still
 * pass a `.hostname`-only check — confirmed by execution — and has no
 * legitimate reason to appear in this feed, so both are rejected outright.
 * @param {unknown} value
 * @returns {string}
 */
export function cleanUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:'
      && parsed.hostname === TRUSTED_JOB_HOST
      && parsed.port === ''
      && parsed.username === ''
      && parsed.password === ''
      ? parsed.href
      : '';
  } catch {
    return '';
  }
}

/**
 * Normalizes one raw `results[]` record into a Job plus its jobPostId (kept
 * for dedup, stripped before the provider returns it). Returns null when the
 * posting lacks a usable id, title, or trusted url.
 *
 * `company` prefers `hiringCompany` (the real employer) over `postedCompany`
 * (the poster, which is a recruitment agency when `isPostedOnBehalf` is
 * true) — confirmed live samples never populated `hiringCompany`, but the
 * schema clearly reserves it for exactly this case, so preferring it costs
 * nothing on the common path and gets the right answer on the uncommon one.
 * @param {any} r
 * @returns {({title: string, url: string, company: string, location: string, postedAt?: number, id: string}) | null}
 */
export function normalizeJob(r) {
  const id = r && r.metadata && r.metadata.jobPostId;
  const title = String((r && r.title) || '').trim();
  const url = cleanUrl(r && r.metadata && r.metadata.jobDetailsUrl);
  if (!id || !title || !url) return null;
  const company = String(
    (r.hiringCompany && r.hiringCompany.name)
    || (r.postedCompany && r.postedCompany.name)
    || '',
  ).trim();
  const districts = Array.isArray(r.address && r.address.districts) ? r.address.districts : [];
  const location = districts.map((d) => d && d.location).filter(Boolean).join(', ');
  const result = { title, url, company, location, id: String(id) };
  const posted = Date.parse((r.metadata && r.metadata.newPostingDate) || '');
  if (Number.isFinite(posted)) result.postedAt = posted;
  return result;
}

const API_URL = 'https://api.mycareersfuture.gov.sg/v2/search';

/** @type {Provider} */
export default {
  id: 'mycareersfuture',

  detect(entry) {
    return entry?.provider === 'mycareersfuture' ? { url: API_URL } : null;
  },

  /**
   * Fetches and normalizes postings from MyCareersFuture's public search API.
   * @param {{ name?: string, mycareersfuture?: any }} entry
   * @param {{ fetchJson: (url: string, opts?: object) => Promise<any>, maxPages?: number }} ctx
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string, postedAt?: number}>>}
   */
  async fetch(entry, ctx) {
    const { size, keywords: ownKeywords } = parseConfig(entry);
    let keywords = ownKeywords;
    // Fall back to config/profile.yml's target_roles when this entry has no
    // mycareersfuture.keywords[] of its own — same convention vdab.mjs and
    // jobbankca.mjs use, so a user who already onboarded with target roles
    // doesn't have to duplicate them into every keyword-required provider's
    // config by hand.
    if (!keywords.length) keywords = resolveProfileKeywords();
    if (!keywords.length) {
      throw new Error(`mycareersfuture: entry "${entry?.name || '(unnamed)'}" has no mycareersfuture.keywords[] and no config/profile.yml target_roles to fall back to`);
    }

    // Same probe-vs-real-scan split as vdab.mjs/jobbankca.mjs: verify-portals.mjs's
    // bounded health probe passes ctx.maxPages (paginate() reads it) so a
    // liveness check can't walk the whole board, and any failure surfaces.
    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;

    /** @param {string} keyword */
    const walkKeyword = (keyword) => paginate(ctx, entry, {
      start: 0,
      fetchPage: async (page) => {
        const json = await fetchJsonWithRetry(ctx, `${API_URL}?limit=${size}&page=${page}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ search: keyword, sortBy: ['new_posting_date'], page }),
          redirect: 'error',
          timeoutMs: 12_000,
        });
        // No results array is a changed envelope: a failed page, never an empty search.
        const results = Array.isArray(json && json.results) ? json.results : null;
        if (!results) return { rows: null, items: [] };
        const items = results.map(normalizeJob).filter(Boolean);
        return { rows: results, items, next: results.length < size ? null : page + 1 }; // short page → done
      },
      idOf: (job) => job.id,
      // Progress counts every record returned, kept or not; one with a blank
      // or missing jobPostId is keyed by its row fingerprint.
      rowId: (/** @type {any} */ r) => r?.metadata?.jobPostId,
    });

    const byId = new Map();
    const errors = [];
    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} */
    const walks = [];
    let succeeded = 0; // keywords whose first request completed (i.e. the source answered)
    for (const keyword of keywords) {
      let walk;
      try {
        walk = await walkKeyword(keyword);
        succeeded++;
      } catch (err) {
        if (probing) throw err;
        // Recall-first: tolerate a single failed keyword and keep going.
        errors.push(`"${keyword}": ${(err && err.message) || err}`);
        walks.push({ reason: 'fetch-error', fetched: 0 });
        continue;
      }
      if (walk.error) errors.push(`"${keyword}": ${(/** @type {any} */ (walk.error)?.message) || walk.error}`);
      walks.push(walk.truncated);
      for (const job of walk.items) {
        if (!byId.has(job.id)) byId.set(job.id, job);
      }
    }

    // Total outage = every keyword request failed. A keyword that answered
    // with zero results is not an outage, so key off the success count, not
    // the deduped result size — otherwise a legitimately-empty search throws.
    if (succeeded === 0 && errors.length) {
      throw new Error(`mycareersfuture: all ${keywords.length} keyword request(s) failed — ${errors[0]}`);
    }

    const jobs = [...byId.values()].map(({ id, ...job }) => job);
    // A keyword that failed (or failed mid-walk) was not read whole, so the
    // board is only partly read; an entry max_pages is reported the same way.
    // scan.mjs takes a board's health from the returned array: unmarked, it
    // logs the board reachable as if every keyword had answered.
    return reportWalks(jobs, 'mycareersfuture', entry?.name, walks);
  },
};
