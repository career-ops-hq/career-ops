// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

// Single-company ATS adapter for public Beisen (北森) career boards on
// `{tenant}.zhiye.com` (target list: `tracked_companies:`).
//
// Each tenant exposes a public, zero-auth JSON list endpoint on its own host:
//
//   POST https://{tenant}.zhiye.com/api/Jobad/GetJobAdPageList
//   {"PageIndex": 0, "PageSize": 50, "KeyWords": "", "SpecialType": 0,
//    "PortalId": "", "DisplayFields": ["LocId"]}
//   → {"Code": 200, "Count": 206, "Data": [{
//        "Id": "<guid>", "JobAdId": 430044249, "CategoryId": "1",
//        "JobAdName": "...", "LocNames": ["..."],
//        "PostDate": "2026-12-20T00:00:00", "EndTime": "2027-01-31T00:00:00",
//        "Duty": "...", "Require": "..."
//      }]}
//
// Beisen calls the location display field `LocId` in `DisplayFields`, which
// materializes human-readable place names in `LocNames`. Some tenants omit
// `LocNames` on list rows even when requested; for rows that pass the scan's
// `ctx.titleWanted` gate and carry a GUID `Id`, the adapter makes a bounded,
// paced backfill call to the public detail endpoint:
//
//   GET https://{tenant}.zhiye.com/api/JobAd/GetJobAdInfo
//       ?jobAdId=<guid>&category=<1|2|3>&displayFields=["LocId"]
//
// Backfill is skipped during health probes (`ctx.maxPages` set), capped at 30
// requests per board spaced 1 s apart, and circuit-breaks immediately on HTTP
// or payload 401/403/429 or a Cloudflare challenge.
//
//   - name: Example Beisen Co
//     careers_url: https://exampleco.zhiye.com/social
//     max_pages: 20

import { fetchJsonWithRetry, isCloudflareChallenge, isRetryableError, sleep } from './_http.mjs';
import { coerceId, identityId } from './_ids.mjs';
import { resolvePageBound } from './_page-bound.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const ID = 'beisen-zhiye';
const HOST_RE = /^[a-z0-9-]+\.zhiye\.com$/u;
const GUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const LEGACY_ID_RE = /^[a-z0-9_-]+$/iu;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?([Zz]|[+-]\d{2}:?\d{2})?$)/u;

const PAGE_SIZE = 50;
const DEFAULT_MAX_PAGES = 20; // 20 * 50 = 1,000 postings
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 2100;
const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;

/** @type {Record<number, string>} */
const CHANNELS = { 1: 'social', 2: 'campus', 3: 'intern' };
// Beisen names the display field LocId but returns location names in LocNames.
const LOCATION_FIELDS = ['LocId'];
const MAX_LOCATION_DETAILS = 30;
const LOCATION_DETAIL_RETRIES = 2;
const LOCATION_DETAIL_DELAY_MS = 1000;

/** @param {unknown} value */
function textField(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Parse a string or number field into a number without calling `ToPrimitive`
 * on arbitrary objects (such as `{ toString: null }`).
 * @param {unknown} value
 * @returns {number}
 */
function numericCode(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim()) return Number(value);
  return NaN;
}

/**
 * Validate and extract the canonical HTTPS origin `https://{tenant}.zhiye.com`
 * from `entry.api` or `entry.careers_url`. Only the validated hostname is kept;
 * any path, query, fragment, or port on the input URL is discarded.
 * @param {any} entry
 * @returns {string | null}
 */
function originFor(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const value of [entry.api, entry.careers_url]) {
    if (typeof value !== 'string' || !value.trim()) continue;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) continue;
      const host = url.hostname.toLowerCase();
      if (HOST_RE.test(host)) return `https://${host}`;
    } catch {
      // A malformed field cannot supply an ATS host.
    }
  }
  return null;
}

/**
 * Parse a Beisen date or timestamp into epoch ms, validating the calendar date
 * and rejecting unset placeholders (Beisen uses `0001-01-01T00:00:00` for unset
 * dates). Naive timestamps without a timezone are interpreted as China local
 * time (`+08:00`).
 * @param {unknown} value
 * @returns {{ ms: number, utcDayMs: number, dateOnlyOrMidnight: boolean } | null}
 */
function parseChinaDate(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0 || value > 8.63e15) return null;
    const d = new Date(value + CHINA_OFFSET_MS);
    const utcDayMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return { ms: value, utcDayMs, dateOnlyOrMidnight: false };
  }
  const raw = textField(value);
  const match = DATE_RE.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcDayMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcDayMs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  const hasTime = match[4] !== undefined;
  const hour = hasTime ? Number(match[4]) : 0;
  const minute = hasTime ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const iso = hasTime ? raw.replace(' ', 'T') : `${match[1]}-${match[2]}-${match[3]}T00:00:00`;
  const tz = match[7];
  const ms = Date.parse(tz ? iso : `${iso}+08:00`);
  if (!Number.isFinite(ms)) return null;
  const dateOnlyOrMidnight = !hasTime || (hour === 0 && minute === 0 && second === 0);
  return { ms, utcDayMs, dateOnlyOrMidnight };
}

/**
 * Convert a Beisen `PostDate` into `Job.postedAt`. Date-only values and
 * China-midnight timestamps are kept on their printed calendar day in UTC so
 * UTC-day comparisons never shift them one day earlier.
 * @param {unknown} value
 * @returns {number | undefined}
 */
export function parseBeisenPostedAt(value) {
  const parsed = parseChinaDate(value);
  if (!parsed) return undefined;
  return parsed.dateOnlyOrMidnight ? Math.max(parsed.ms, parsed.utcDayMs) : parsed.ms;
}

/**
 * Compute a `closes YYYY-MM-DD` note and expiration flag in China local time.
 * @param {unknown} value
 * @param {number} [now]
 * @returns {{ note?: string, expired?: boolean }}
 */
export function closingNote(value, now = Date.now()) {
  const parsed = parseChinaDate(value);
  if (!parsed) return {};
  const closeDate = new Date(parsed.ms + CHINA_OFFSET_MS).toISOString().slice(0, 10);
  const todayChina = new Date(now + CHINA_OFFSET_MS).toISOString().slice(0, 10);
  return { note: `closes ${closeDate}`, expired: closeDate < todayChina };
}

/** @param {any} row */
function locationsOf(row) {
  const raw = Array.isArray(row?.LocNames)
    ? row.LocNames
    : textField(row?.LocNames).split(/[,，;；]/u);
  return [...new Set(raw.map(textField).filter(Boolean))];
}

/**
 * @param {string} origin
 * @param {any} row
 * @param {string | undefined} legacyId
 */
function postingUrl(origin, row, legacyId) {
  const guid = textField(row?.Id);
  if (GUID_RE.test(guid)) {
    const channel = CHANNELS[numericCode(row.CategoryId)] ?? 'social';
    return `${origin}/${channel}/detail?jobAdId=${guid}`;
  }
  return legacyId ? `${origin}/zpdetail/${legacyId}` : '';
}

/**
 * Validate and normalize one `GetJobAdPageList` response page.
 * Throws descriptively if the envelope is not `{ Code: 200, Data: [...] }`;
 * malformed or expired individual rows are dropped without failing the page.
 *
 * @param {any} json
 * @param {{ origin: string, tenant: string, companyName: string, now?: number }} opts
 * @returns {{ jobs: Job[], rawCount: number, rawRows: any[], total: number | undefined }}
 */
export function parseBeisenPage(json, { origin, tenant, companyName, now = Date.now() }) {
  if (!json || typeof json !== 'object' || numericCode(json.Code) !== 200 || !Array.isArray(json.Data)) {
    const codeLabel = json && typeof json === 'object'
      ? (typeof json.Code === 'number' || typeof json.Code === 'string'
        ? json.Code
        : json.Code === undefined ? 'missing' : typeof json.Code)
      : '';
    const got = json && typeof json === 'object'
      ? `Code=${codeLabel}, keys=[${Object.keys(json).join(', ')}]`
      : typeof json;
    throw new Error(`${ID}: unexpected response — expected Code=200 and Data[], got: ${got}`);
  }

  const rawRows = json.Data;
  const total = Number.isInteger(json.Count) && json.Count >= 0 ? json.Count : undefined;
  /** @type {Job[]} */
  const jobs = [];

  for (const row of rawRows) {
    if (!row || typeof row !== 'object') continue;
    const title = textField(row.JobAdName);
    if (!title) continue;

    const rawId = coerceId(row.JobAdId);
    const legacyId = rawId && LEGACY_ID_RE.test(rawId) ? rawId : undefined;
    const url = postingUrl(origin, row, legacyId);
    if (!url) continue;

    const { note, expired } = closingNote(row.EndTime, now);
    if (expired) continue;

    const guid = textField(row.Id);
    const postingId = (legacyId ? identityId(row.JobAdId) : null)
      ?? (GUID_RE.test(guid) ? identityId(row.Id) : null);

    const locations = locationsOf(row);
    const postedAt = parseBeisenPostedAt(row.PostDate);
    const description = [textField(row.Duty), textField(row.Require)].filter(Boolean).join('\n\n');

    /** @type {Job & { note?: string }} */
    const job = {
      title,
      url,
      company: companyName,
      location: locations.join(' · '),
      ...(locations.length ? { locations } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(description ? { description } : {}),
      ...(note ? { note } : {}),
      ...(postingId ? { listingIdentity: { ats_provider: ID, board_slug: tenant, posting_id: postingId } } : {}),
    };
    jobs.push(job);
  }

  return { jobs, rawCount: rawRows.length, rawRows, total };
}

/**
 * Backfill missing locations for postings that pass `ctx.titleWanted`, capped
 * at 30 total detail attempts spaced 1 s apart (bounded retries on transient
 * failures count toward the same cap). Skipped during probes or after list
 * transport/access failures, and circuit-breaks immediately on 401/403/429
 * or Cloudflare challenges.
 *
 * @param {any} jobs
 * @param {any} ctx
 * @param {string} origin
 * @param {boolean} probing
 */
async function fillMissingLocations(jobs, ctx, origin, probing) {
  if (probing || typeof ctx?.titleWanted !== 'function') return;
  if (['rate-limited', 'access-limited', 'login-required', 'fetch-error'].includes(jobs.truncated?.reason)) return;

  let requests = 0;
  const detailCtx = {
    sleep: typeof ctx.sleep === 'function' ? (ms) => ctx.sleep(ms) : undefined,
    fetchJson: (requestUrl, opts) => {
      requests++;
      return ctx.fetchJson(requestUrl, opts);
    },
  };

  for (const job of jobs) {
    const remaining = MAX_LOCATION_DETAILS - requests;
    if (remaining <= 0) break;
    if (job.location || !ctx.titleWanted(job.title)) continue;

    const posting = new URL(job.url);
    const jobAdId = posting.searchParams.get('jobAdId');
    // The public detail API accepts GUIDs; legacy numeric IDs return Code=500.
    if (!jobAdId) continue;

    const category = Object.keys(CHANNELS).find((key) => posting.pathname === `/${CHANNELS[Number(key)]}/detail`) ?? '1';
    const url = new URL('/api/JobAd/GetJobAdInfo', origin);
    url.search = new URLSearchParams({
      jobAdId,
      category,
      displayFields: JSON.stringify(LOCATION_FIELDS),
    }).toString();

    await sleep(LOCATION_DETAIL_DELAY_MS, ctx);
    try {
      const json = /** @type {any} */ (await fetchJsonWithRetry(
        detailCtx,
        url.href,
        {
          redirect: 'error',
          headers: { Accept: 'application/json' },
        },
        {
          retries: Math.min(LOCATION_DETAIL_RETRIES, remaining - 1),
          isRetryable: (error) => error?.status !== 429 && isRetryableError(error),
        },
      ));
      const code = numericCode(json?.Code);
      if ([401, 403, 429].includes(code)) break;
      if (code !== 200 || textField(json?.Data?.Id).toLowerCase() !== jobAdId.toLowerCase()) continue;
      const locations = locationsOf(json.Data);
      if (locations.length) {
        job.location = locations.join(' · ');
        job.locations = locations;
      }
    } catch (error) {
      if ([401, 403, 429].includes(error?.status) || isCloudflareChallenge(error)) break;
    }
  }
}

/** @type {Provider} */
export default {
  id: ID,

  detect(entry) {
    const origin = originFor(entry);
    return origin ? { url: origin } : null;
  },

  async fetch(entry, ctx) {
    const origin = originFor(entry);
    if (!origin) throw new Error(`${ID}: expected an HTTPS tenant on zhiye.com`);

    const tenant = new URL(origin).hostname.split('.')[0];
    const companyName = textField(entry?.name) || tenant;
    const entryMaxPages = resolvePageBound(entry, null, { defaultMax: DEFAULT_MAX_PAGES, cap: MAX_PAGES_CAP });
    const pagesToFetch = resolvePageBound(entry, ctx, { defaultMax: DEFAULT_MAX_PAGES, cap: MAX_PAGES_CAP });
    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;

    /** @type {Job[]} */
    const jobs = [];
    const seen = new Set();
    let fetched = 0;
    /** @type {number | undefined} */
    let total;
    /** @type {string | undefined} */
    let previousPage;
    let stopReason = 'complete';
    let pageIndex = 0;

    for (; pageIndex < pagesToFetch; pageIndex++) {
      if (pageIndex > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(
          ctx,
          `${origin}/api/Jobad/GetJobAdPageList`,
          {
            method: 'POST',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              PageIndex: pageIndex,
              PageSize: PAGE_SIZE,
              KeyWords: '',
              SpecialType: 0,
              PortalId: '',
              // A page-limited health probe only needs the default list fields.
              ...(!probing ? { DisplayFields: LOCATION_FIELDS } : {}),
            }),
          },
          probing ? { retries: 0 } : undefined,
        );
      } catch (error) {
        // First-page failures and health-probe errors propagate unwrapped so
        // dead boards fail loudly and ProbePageBudgetReached keeps its identity.
        if (pageIndex === 0 || probing) throw error;
        stopReason = error?.status === 429 ? 'rate-limited'
          : error?.status === 401 ? 'login-required'
          : error?.status === 403 || error?.status === 405 || isCloudflareChallenge(error) ? 'access-limited'
          : 'fetch-error';
        const message = error instanceof Error ? error.message : String(error);
        console.error(`⚠️  ${ID}: ${companyName} truncated at page ${pageIndex + 1} (${fetched} read): ${message}`);
        break;
      }

      const parsed = parseBeisenPage(json, { origin, tenant, companyName });
      if (parsed.total !== undefined) total = parsed.total;
      if (parsed.rawCount === 0) break;

      const signature = JSON.stringify(parsed.rawRows);
      if (signature === previousPage) {
        stopReason = 'repeated-page';
        console.error(`⚠️  ${ID}: ${companyName} repeated page ${pageIndex} at page ${pageIndex + 1} (${fetched} read), the board may hold more`);
        break;
      }
      previousPage = signature;
      fetched += parsed.rawCount;

      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      if (parsed.rawCount < PAGE_SIZE || (total !== undefined && fetched >= total)) break;
    }

    const reachedEntryCap = stopReason === 'complete'
      && pageIndex === pagesToFetch
      && pageIndex === entryMaxPages
      && (!probing || entryMaxPages <= /** @type {number} */ (ctx.maxPages));
    if (reachedEntryCap) {
      stopReason = 'page-cap';
      console.error(`⚠️  ${ID}: ${companyName} truncated at max_pages=${entryMaxPages} (${fetched}${total !== undefined ? ` of ${total}` : ''} read), raise max_pages on this entry for more`);
    }

    if (stopReason !== 'complete') {
      markTruncated(jobs, stopReason, {
        fetched,
        ...(total !== undefined ? { total } : {}),
      });
    }

    await fillMissingLocations(jobs, ctx, origin, probing);
    return jobs;
  },
};
