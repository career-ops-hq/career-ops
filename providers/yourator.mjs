// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { paginate, reportWalks } from './_paginate.mjs';
import { coerceId } from './_ids.mjs';

// Yourator provider — yourator.co, a Taiwanese job board focused on startups
// and digital roles. Public JSON API, no auth, no cookie, no Referer:
//
//   https://www.yourator.co/api/v4/jobs?page=N
//   → { payload: { hasMore, currentPage, nextPage, jobs: [ { id, name, path,
//       salary, lastActiveAt, location, companyId, tags, company: { brand, … },
//       thirdPartyUrl, externalSource } ], recommendedJobs, trendingKeywords } }
//
// Configure via a `job_boards` (or `tracked_companies`) entry with
// `provider: yourator`:
//
//   - name: Yourator (Taiwan startup board)
//     provider: yourator
//     careers_url: https://www.yourator.co/jobs
//     enabled: true
//
// --- Design notes -----------------------------------------------------------
//
// URL / dedup key. Each posting may carry `thirdPartyUrl` — the employer's own
// ATS page (teamdoor.io, Greenhouse, Lever, BambooHR, Breezy, or a self-hosted
// careers site) — and that is the emitted URL, per Source Indexing Policy rule
// 2: the shortest verifiable path to the employer. The Yourator posting page
// (SITE_ORIGIN + `path`) is the fallback, used when a row has no usable
// thirdPartyUrl. A live walk on 2026-08-18 found 636 of 1,760 rows (36.1%)
// carrying one, all https:, none pointing back at yourator.co.
//
// Following remotli.mjs and jobvite.mjs, the emitted URL is accepted from any
// https: origin and is NOT host-pinned: it is display-only and never fetched by
// this provider, so the host lock belongs on the API URLs we actually request
// (assertYouratorUrl), not on the URLs we hand downstream. Non-https and
// malformed values fall back to the Yourator page rather than being trusted.
//
// UTM stripping. Five of those 636 rows arrive with the board's ad-campaign
// parameters appended (`utm_source=yourator&utm_medium=ads&utm_campaign=…`).
// They are dropped from the emitted URL for two reasons: the same role reached
// through the employer's direct ATS provider must dedup to the same key, and
// rule 3 says paid placement does not reach the candidate — that includes not
// forwarding the placement's attribution. Only `utm_*` keys are removed; any
// functional query parameter (a job id, a tenant slug) survives.
//
// Complete inventory (rule 3). The API exposes no free-text search parameter —
// q / keyword / search / term / query / title are all accepted and silently
// ignored, returning the unfiltered board — and no filter parameter is needed
// for full coverage: the default view IS the complete inventory. The provider
// therefore walks every page until `payload.hasMore` turns false and lets
// scan.mjs's title/content/location filters decide (rule 5). This matters more
// than it looks: the board's ordering is not purely chronological, and the five
// ad-carrying rows all landed in pages 1-18 of 88. A shallow default would have
// captured 100% of the promoted rows and 11% of the board — precisely the
// response bias rule 3 exists to prevent. There is no page cap: the walk ends
// only on proof the board is done (providers/_paginate.mjs): hasMore:false, an
// empty page, or a page of ids already seen. An entry `max_pages` is an
// explicit sample, reported as a partial read.
//
// Employer attribution. `company.brand` carries the real employer (151 distinct
// companies across the board), not the aggregator's name, so tracker rows land
// under the actual employer and the cross-listing check has something to
// compare against.
//
// No postedAt. The API publishes only `lastActiveAt`, a localized relative
// string ("一天內更新"), with no absolute timestamp anywhere in the payload.
// Per the Job contract, postedAt is omitted rather than guessed — a synthesized
// date would silently corrupt scan-ats-full.mjs's recency filtering.

const SITE_ORIGIN = 'https://www.yourator.co';
const FEED_BASE = `${SITE_ORIGIN}/api/v4/jobs`;
const TRUSTED_HOST = 'www.yourator.co';
const PAGE_DELAY_MS = 200;

/** @param {string} url */
function assertYouratorUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`yourator: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`yourator: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`yourator: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return url;
}

/**
 * Canonical URL for a posting — Source Indexing Policy rule 2, "the shortest
 * verifiable path to the employer the source exposes".
 *
 * Prefers `thirdPartyUrl` (the employer's own ATS page), with the board's
 * `utm_*` ad parameters stripped. Accepts any https: origin — the value is
 * display-only and never fetched here. Falls back to the Yourator posting page
 * when thirdPartyUrl is absent, non-https or malformed. Returns '' when neither
 * is usable, and the caller drops the row.
 *
 * `path` must be site-root-relative: "//evil.example/x" resolves away from
 * SITE_ORIGIN under the WHATWG URL parser (as does a leading "/\"), so those
 * shapes are rejected before parsing rather than after.
 *
 * @param {any} j
 * @returns {string}
 */
export function resolveYouratorUrl(j) {
  const raw = typeof j.thirdPartyUrl === 'string' ? j.thirdPartyUrl.trim() : '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:') {
        for (const key of [...parsed.searchParams.keys()]) {
          if (key.toLowerCase().startsWith('utm_')) parsed.searchParams.delete(key);
        }
        return parsed.href;
      }
    } catch {
      // malformed — fall through to the board page
    }
  }

  const rawPath = typeof j.path === 'string' ? j.path.trim() : '';
  if (!rawPath.startsWith('/') || rawPath.startsWith('//') || rawPath.startsWith('/\\')) return '';
  try {
    const parsed = new URL(rawPath, SITE_ORIGIN);
    if (parsed.protocol === 'https:' && parsed.hostname === TRUSTED_HOST) return parsed.href;
  } catch {
    // malformed path → unusable
  }
  return '';
}

/**
 * Normalize a single Yourator job. Exported for unit tests.
 *
 * Field mapping → the normalized Job shape:
 *   - title:    `name`, trimmed (rows without one are dropped).
 *   - url:      see resolveYouratorUrl (rows with no usable URL are dropped).
 *   - company:  `company.brand`, falling back to the portal entry name, then "Yourator".
 *   - location: `location` — a Taiwanese city name, e.g. "臺北市".
 *   - postedAt: never emitted; see the header note.
 *
 * @param {any} j
 * @param {string} [fallbackCompany]
 * @returns {{ title: string, url: string, company: string, location: string } | null}
 */
export function normalizeYouratorJob(j, fallbackCompany) {
  if (!j || typeof j !== 'object') return null;

  const title = typeof j.name === 'string' ? j.name.trim() : '';
  if (!title) return null;

  const url = resolveYouratorUrl(j);
  if (!url) return null;

  const brand = typeof j.company?.brand === 'string' ? j.company.brand.trim() : '';
  const company = brand || fallbackCompany || 'Yourator';
  const location = typeof j.location === 'string' ? j.location.trim() : '';

  return { title, url, company, location };
}

/** @type {Provider} */
export default {
  id: 'yourator',

  async fetch(entry, ctx) {
    assertYouratorUrl(FEED_BASE);
    const fallbackCompany = entry?.name;

    /** @param {number} page */
    const fetchPage = async (page) => {
      const url = `${FEED_BASE}?page=${page}`;
      // redirect:'error' prevents SSRF via server-side redirects
      const json = await ctx.fetchJson(url, { redirect: 'error' });
      const jobs = json?.payload?.jobs;
      if (!Array.isArray(jobs)) {
        throw new Error(
          `yourator: unexpected API response on page ${page} — expected { payload: { jobs: [...] } }, got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`,
        );
      }
      // Each kept row carries its board key, so two postings that share an
      // employer URL stay two postings (the board never dedups by URL).
      const key = (j, i) => String(coerceId(j?.id) || (typeof j?.path === 'string' && j.path) || `${page}:${i}`);
      const items = [];
      jobs.forEach((j, i) => {
        const job = normalizeYouratorJob(j, fallbackCompany);
        if (job) items.push({ key: key(j, i), job });
      });
      // `hasMore` is the API's own end-of-board signal: past the last page it
      // answers with an empty array and hasMore:false. A short-page heuristic
      // is deliberately NOT used: a single short intermediate page would
      // silently truncate the board.
      return { rows: jobs, items, next: json.payload.hasMore === true ? page + 1 : null };
    };

    // Progress is keyed on the raw row's own id, else its path; a row with
    // neither is keyed by its content (never by its position on the page).
    const walk = await paginate(ctx, entry, {
      start: 1, fetchPage, idOf: (it) => it.key, delayMs: PAGE_DELAY_MS,
      rowId: (j) => coerceId(j?.id) || (typeof j?.path === 'string' && j.path ? `path:${j.path}` : null),
    });
    return reportWalks(walk.items.map((it) => it.job), 'yourator', entry?.name, [walk.truncated]);
  },
};
