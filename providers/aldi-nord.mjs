// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// ALDI Nord provider — single-company (pattern: ibm/dassault/rheinmetall), for
// `tracked_companies:` entries. It reads the job search API of the ALDI Nord
// group's own country sites: the same Next.js front on every host below calls
//
//   POST https://{host}/api/job/hr/query
//   {"careerLevelIds":[],"jobTypeParams":{"jobTypeIds":[]},"jobCategoryIds":[...],
//    "title":"","location":{"searchPhrase":""},"page":N,"locale":"de-DE"}
//   → {"total":N,"hasNextPage":true,"page":N,"locale":"de-DE","results":[...]}
//
// No cookie, token or login. The backend is shared: `locale` alone selects the
// country's postings, so each host is asked only for its own locales (an
// unknown locale answers an empty 200, which is why the provider validates it
// rather than the server). Belgium serves two separate posting sets, nl-BE and
// fr-BE, and both are read by default. The provider sends no `channelId`:
// www.aldi.pl's own page does, and that hides the IT postings of a second
// channel whose posting pages on www.aldi.pl are live.
//
// `page` is cumulative, the way the site's "show more" button uses it: page N
// returns the first 10·N rows, and a page at or past the end returns all of
// them with hasNextPage false. So a walk is never one request per 10 rows. The
// provider asks for page 1 (the probe page, and the source's `total`), then for
// the page that covers `total`: two list requests per locale on a full scan.
// The walk ends only on proof the list is done (providers/_paginate.mjs):
// hasNextPage false, or a response with no posting not already read. A
// covering page that still reports more rows (the list grew between the two
// requests, or `total` is too low, or there is no total) is followed by the
// page at least twice as far, so a list of any size is read in a logarithmic
// number of requests and never cut at a fixed count. A response that reports
// more rows but adds none is kept and marked incomplete. A later response
// with no more than 10 rows while page 1 was full means the parameter is no
// longer cumulative; the first page is kept and a warning says so.
//
// One posting page per row: https://{host}{detail path}{slugTitle}-{postingId}.html,
// the link the site's own job card carries. The list has no description and
// no requisition number (both are only on the per-posting detail API, which
// this provider does not call), so `description` and `requisitionId` are
// never set; `language` is the locale the response echoes.
//
// The provider reads only /api/job/hr/query, and the posting URLs it returns
// carry no query. robots.txt under `User-agent: *` disallows neither; it does
// disallow the apply pages (?jobId=), which the provider never requests.
//
// Entry config (all optional):
//   aldi_nord:
//     locales: [nl-BE]          # default: every locale of the host
//     categories: ['10420']     # jobCategoryIds; default: all categories
// An entry max_pages is an explicit, reported sample of that many list
// requests per locale (each request can cover many 10-row pages).

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

/**
 * The confirmed country sites: each host's locales and the path its job cards
 * link a posting under. www.aldi.dk is not here: it does not serve the API.
 * @type {Readonly<Record<string, Readonly<Record<string, string>>>>}
 */
export const SITES = Object.freeze({
  'www.aldi-nord.de': Object.freeze({ 'de-DE': '/karriere/detail/' }),
  'www.aldi.nl': Object.freeze({ 'nl-NL': '/carriere/detail/' }),
  'www.aldi.be': Object.freeze({ 'nl-BE': '/jobs/detail/', 'fr-BE': '/fr/jobs/detail/' }),
  'www.aldi.lu': Object.freeze({ 'fr-LU': '/jobs/detail/' }),
  'www.aldi.fr': Object.freeze({ 'fr-FR': '/carriere/detail/' }),
  'www.aldi.es': Object.freeze({ 'es-ES': '/empleo/detail/' }),
  'www.aldi.pt': Object.freeze({ 'pt-PT': '/carreira/detail/' }),
  'www.aldi.pl': Object.freeze({ 'pl-PL': '/praca/detail/' }),
});

const PAGE_SIZE = 10; // fixed by the API; size/limit fields in the body are ignored
const INTER_REQUEST_DELAY_MS = 250;
// One response can carry a whole country list of a few MB, so the default 10 s
// is raised.
const LIST_TIMEOUT_MS = 30_000;
// Which reason the entry's marker keeps when its locales stopped differently:
// a broken locale outranks a source that reported more rows, and that outranks
// an entry limit, whose remedy is only a config change.
/** @type {Readonly<Record<string, number>>} */
const STOP_REASON_RANK = Object.freeze({ 'entry-limit': 1, 'source-reports-more': 2, 'not-cumulative': 3, 'fetch-error': 3, 'safety-ceiling': 3 });

/**
 * @param {unknown} raw
 * @returns {string | null} the www host of a confirmed ALDI Nord site, or null
 */
export function resolveSiteHost(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  const www = host.startsWith('www.') ? host : `www.${host}`;
  return Object.hasOwn(SITES, www) ? www : null;
}

/** @param {any} entry */
function entryUrl(entry) {
  if (typeof entry?.careers_url === 'string' && entry.careers_url) return entry.careers_url;
  if (typeof entry?.api === 'string' && entry.api) return entry.api;
  return null;
}

/**
 * Reads the `aldi_nord:` block. A wrong value throws: a typo would otherwise
 * read as an empty board (unknown locale) or a 502 (non-numeric id).
 * @param {any} entry
 * @param {string} host
 * @returns {{ locales: string[], categories: string[] }}
 */
export function resolveConfig(entry, host) {
  const cfg = entry?.aldi_nord ?? {};
  if (typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('aldi-nord: aldi_nord must be a mapping');
  const known = Object.keys(SITES[host]);

  let locales = known;
  if (cfg.locales !== undefined) {
    if (!Array.isArray(cfg.locales) || cfg.locales.length === 0) {
      throw new Error(`aldi-nord: aldi_nord.locales must be a non-empty list (${host} serves ${known.join(', ')})`);
    }
    locales = [];
    for (const raw of cfg.locales) {
      const match = known.find((k) => typeof raw === 'string' && k.toLowerCase() === raw.trim().toLowerCase());
      if (!match) throw new Error(`aldi-nord: locale ${JSON.stringify(raw)} is not served by ${host} (${known.join(', ')})`);
      if (!locales.includes(match)) locales.push(match);
    }
  }

  let categories = [];
  if (cfg.categories !== undefined) {
    if (!Array.isArray(cfg.categories)) throw new Error('aldi-nord: aldi_nord.categories must be a list of category ids');
    for (const raw of cfg.categories) {
      const id = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : '';
      if (!/^\d+$/.test(id)) throw new Error(`aldi-nord: category ${JSON.stringify(raw)} is not a numeric jobCategoryId`);
      if (!categories.includes(id)) categories.push(id);
    }
  }
  return { locales, categories };
}

/**
 * @param {string} locale
 * @param {string[]} categories
 * @param {number} page
 */
export function buildQueryBody(locale, categories, page) {
  return JSON.stringify({
    careerLevelIds: [],
    jobTypeParams: { jobTypeIds: [] },
    jobCategoryIds: categories,
    title: '',
    location: { searchPhrase: '' },
    page,
    locale,
  });
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = Date.parse(value.trim());
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

/**
 * Distinct cities, then the country once when every location shares it
 * ("Kamen / Bergkamen, Germany"); otherwise "City, Country" per place joined
 * with "; ". The street, zip code and region are left out.
 * @param {unknown} locations
 */
export function formatLocation(locations) {
  /** @type {{ city: string, country: string }[]} */
  const places = [];
  for (const l of Array.isArray(locations) ? locations : []) {
    const city = text(l?.city);
    const country = text(l?.country);
    if (!city && !country) continue;
    if (!places.some((p) => p.city === city && p.country === country)) places.push({ city, country });
  }
  if (places.length === 0) return '';
  const countries = [...new Set(places.map((p) => p.country).filter(Boolean))];
  if (countries.length <= 1) {
    const cities = [...new Set(places.map((p) => p.city).filter(Boolean))];
    return [cities.join(' / '), countries[0]].filter(Boolean).join(', ');
  }
  return places.map((p) => [p.city, p.country].filter(Boolean).join(', ')).join('; ');
}

/**
 * One response → its rows and the source's own counts. A body that is not
 * the documented envelope throws; a bad row is skipped.
 * @param {any} json
 * @param {{ host: string, detailPath: string, locale: string, company: string }} site
 */
export function parseQueryResponse(json, site) {
  const rows = json && typeof json === 'object' && Array.isArray(json.results) ? json.results : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
    throw new Error(`aldi-nord: unexpected response — expected results[], got: [${got}]`);
  }
  const language = text(json.locale) || site.locale;
  const jobs = [];
  for (const row of rows) {
    const title = text(row?.title);
    const slug = typeof row?.slugTitle === 'string' ? safeEncodeURIComponent(row.slugTitle.trim()) : null;
    const id = typeof row?.postingId === 'string' || typeof row?.postingId === 'number'
      ? safeEncodeURIComponent(String(row.postingId).trim())
      : null;
    if (!title || !slug || !id) continue;
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `https://${site.host}${site.detailPath}${slug}-${id}.html`,
      company: site.company,
      location: formatLocation(row.locations),
      language,
    };
    const postedAt = toEpochMs(row.onlineFrom);
    if (postedAt !== undefined) job.postedAt = postedAt;
    jobs.push(job);
  }
  const total = Number.isInteger(json.total) && json.total >= 0 ? json.total : null;
  return { jobs, rows, rawCount: rows.length, total, hasNextPage: json.hasNextPage === true };
}

/** @type {Provider} */
export default {
  id: 'aldi-nord',

  detect(entry) {
    const url = entryUrl(entry);
    return url && resolveSiteHost(url) ? { url } : null;
  },

  async fetch(entry, ctx) {
    const host = resolveSiteHost(entryUrl(entry));
    if (!host) throw new Error(`aldi-nord: ${entry?.name ?? '(unnamed)'} is not on an ALDI Nord careers host (${Object.keys(SITES).join(', ')})`);
    const { locales, categories } = resolveConfig(entry, host);
    const company = text(entry?.name) || 'ALDI Nord';
    const apiUrl = `https://${host}/api/job/hr/query`;

    const ctxMaxPages = Number(ctx?.maxPages);
    const probing = Number.isInteger(ctxMaxPages) && ctxMaxPages > 0;

    /** @param {string} locale @param {number} page */
    const request = (locale, page) => fetchJsonWithRetry(ctx, apiUrl, {
      method: 'POST',
      redirect: 'error',
      timeoutMs: LIST_TIMEOUT_MS,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: buildQueryBody(locale, categories, page),
    });

    let requests = 0;
    /** @type {Array<import('./_paginate.mjs').WalkTruncation | null>} one per locale walk, null when read to its end */
    const walkCuts = [];
    /** @type {string[]} */
    const reasons = [];
    /** @type {import('./_types.js').Job[][]} */
    const perLocale = [];

    // A probe only needs to know the board answers: the first locale is enough.
    for (const locale of probing ? locales.slice(0, 1) : locales) {
      const site = { host, detailPath: SITES[host][locale], locale, company };
      /** @type {ReturnType<typeof parseQueryResponse> | null} */
      let first = null;
      /** @type {ReturnType<typeof parseQueryResponse> | null} */
      let last = null;
      /** @param {number} page */
      const fetchPage = async (page) => {
        requests++;
        let result;
        try {
          result = parseQueryResponse(await request(locale, page), site);
        } catch (err) {
          // Page 1 is not caught by the helper: a locale whose first request
          // fails is a broken board, not a short one. A probe's errors are its
          // own budget, read by identity, so nothing is printed for them.
          if (first && !probing) {
            const hint = /** @type {any} */ (err)?.code === 'response_too_large' ? ' — set max_response_mb on this entry' : '';
            console.error(`⚠️  aldi-nord: ${company} (${locale}) kept the first ${last?.rawCount ?? 0} of ${last?.total ?? '?'} postings: ${/** @type {any} */ (err)?.message ?? err}${hint}`);
          }
          throw err;
        }
        if (first && result.rawCount <= PAGE_SIZE && first.rawCount === PAGE_SIZE) {
          console.error(`⚠️  aldi-nord: ${company} (${locale}) page ${page} returned no more rows than page 1 — the API no longer treats page as cumulative; kept the first ${first.rawCount} of ${first.total ?? '?'} postings`);
          throw Object.assign(new Error('aldi-nord: page is not cumulative'), { notCumulative: true });
        }
        first ??= result;
        last = { ...result, page };
        // Ask next for the page covering the reported total, and never less
        // than twice as far: a total that is missing or too low then costs a
        // logarithmic number of requests, not one per 10 rows.
        const covering = result.total !== null ? Math.ceil(result.total / PAGE_SIZE) : 0;
        return {
          // Progress is judged on every raw row (by postingId), so a response
          // of unusable rows is not read as an empty list.
          rows: result.rows,
          items: result.jobs,
          next: result.hasNextPage ? Math.max(covering, page * 2) : null,
          total: result.total,
        };
      };

      // Locales after the first are paced like any later request.
      if (requests > 0) await sleep(INTER_REQUEST_DELAY_MS, ctx);
      const walk = await paginate(ctx, entry, {
        start: 1, fetchPage, idOf: (job) => job.url, delayMs: INTER_REQUEST_DELAY_MS,
        rowId: (/** @type {any} */ row) => row?.postingId,
      });
      perLocale.push(walk.items);
      // A walk that stopped on a page adding nothing while the source still
      // says hasNextPage is one condition here, whatever the reported total
      // says: the helper names it 'repeated-page' when the total is above the
      // rows seen, and ends it 'no-new-ids' / 'empty' otherwise. This provider
      // reads hasNextPage, the source's own word, so all three are the one
      // 'source-reports-more' stop with its one message.
      const stalled = (walk.end === 'no-new-ids' || walk.end === 'empty' || walk.truncated?.reason === 'repeated-page') && last?.hasNextPage;
      const cut = walk.truncated && !stalled && !(/** @type {any} */ (walk.error)?.notCumulative) ? walk.truncated : null;
      walkCuts.push(cut);
      if (/** @type {any} */ (walk.error)?.notCumulative) {
        reasons.push('not-cumulative');
      } else if (cut) {
        reasons.push(cut.reason);
      } else if (!probing && stalled) {
        // The source reports more rows but the response added none (or none at all).
        reasons.push('source-reports-more');
        console.error(`⚠️  aldi-nord: ${company} (${locale}) incomplete: page ${last.page} returned ${last.rawCount} postings (total ${last.total ?? '?'}) and the source reports more — the list grew during the scan, or its total is too low`);
      }
    }

    const jobs = [];
    const seen = new Set();
    for (const job of perLocale.flat()) {
      if (seen.has(job.url)) continue;
      seen.add(job.url);
      jobs.push(job);
    }
    reportWalks(jobs, 'aldi-nord', company, walkCuts);
    const worst = reasons.reduce((a, r) => (a === null || (STOP_REASON_RANK[r] ?? 3) > (STOP_REASON_RANK[a] ?? 3) ? r : a), /** @type {string | null} */ (null));
    if (worst && /** @type {any} */ (jobs).truncated?.reason !== worst) markTruncated(jobs, worst, { fetched: jobs.length });
    return jobs;
  },
};
