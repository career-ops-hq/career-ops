// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { coerceId } from './_ids.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { departmentTeamFields } from './_department-team.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { workplaceField } from './_workplace-type.mjs';
import { isWorkModelOnly } from './greenhouse.mjs';
import { paginate, reportWalks, malformedPage, parsePage } from './_paginate.mjs';

// Lever provider — hits the public postings endpoint.
// Auto-detects from careers_url via jobs.(eu.)?lever.co/<slug>.
// Handles both explicit `api:` URLs and auto-detection from `careers_url`.

/** Pause between Lever page requests (and before a shrink retry at the same offset). */
const PAGE_DELAY_MS = 250;
const ALLOWED_LEVER_HOSTS = new Set(['api.lever.co', 'api.eu.lever.co']);

// The v0 postings endpoint returns the whole board in one response, with every
// description inlined, so a large board outgrows _http.mjs's 10s default:
// jobgether is 42.8 MB and aborted at 10s on its own (#4177). Same value and
// reasoning as ASHBY_TIMEOUT_MS, the other one-response board-wide ATS feed.
// verify-portals.mjs probes Lever boards with it too, so both read the same board.
export const LEVER_TIMEOUT_MS = 30_000;

/** @param {string} url */
function assertLeverUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`lever: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    throw new Error(`lever: URL must use HTTPS on default port without credentials: ${url}`);
  }
  if (!ALLOWED_LEVER_HOSTS.has(parsed.hostname))
    throw new Error(`lever: untrusted hostname "${parsed.hostname}" — must be one of: ${[...ALLOWED_LEVER_HOSTS].join(', ')}`);
  return url;
}

/** @param {import('./_types.js').PortalEntry} entry */
function resolveApiUrl(entry) {
  // Explicit api: wins — lets an entry keep a human-facing corporate
  // careers_url (e.g. https://www.coalfire.com/careers) while still pinning
  // the Lever postings board (mirrors greenhouse's api: precedence).
  const api = typeof entry?.api === 'string' ? entry.api.trim() : '';
  if (api) {
    assertLeverUrl(api);
    return api;
  }
  let url;
  try {
    url = new URL(typeof entry?.careers_url === 'string' ? entry.careers_url.trim() : '');
  } catch {
    return null;
  }
  const host = url.hostname.match(/^jobs\.((?:eu\.)?lever\.co)$/);
  if (!host) return null;
  const slug = url.pathname.split('/').filter(Boolean)[0];
  if (!slug) return null;
  return `https://api.${host[1]}/v0/postings/${slug}`;
}

// Same word edges as scan.mjs compileLocationKeyword, so "Remotely in Europe"
// does not count as already saying Remote.
const REMOTE_WORD_RE = /(?<![\p{L}\p{M}\p{N}])remote(?![\p{L}\p{M}\p{N}])/iu;

function resolveRawPlaces(categories) {
  const primary = typeof categories?.location === 'string' ? categories.location.trim() : '';
  const all = Array.isArray(categories?.allLocations)
    ? categories.allLocations.filter(l => typeof l === 'string' && l.trim()).map(l => l.trim())
    : [];
  const merged = [];
  for (const l of [primary, ...all]) {
    if (l && !merged.some(m => m.toLowerCase() === l.toLowerCase())) merged.push(l);
  }
  return merged;
}

/**
 * Deduplicated individual places from `categories.location` and `categories.allLocations`,
 * in order, case-insensitively deduped, without appended "Remote" or work models.
 * Exported for tests.
 * @param {any} categories
 * @returns {string[]}
 */
export function resolvePlaces(categories) {
  return resolveRawPlaces(categories).filter(l => !isWorkModelOnly(l));
}

/** Fold `categories.location` together with any extra `categories.allLocations`
 *  into one string. Lever puts a SINGLE primary city in `location`, and exposes
 *  the full set on multi-location postings in `allLocations` — reading only the
 *  former silently hides every other eligible location from scan.mjs's
 *  location_filter (e.g. a req open in Barcelona AND Montevideo looks
 *  Barcelona-only). Mirrors resolveLocation() in providers/remotli.mjs.
 *
 *  `workplaceType` is a top-level posting flag (`remote` | `hybrid` | `onsite`),
 *  not a location. A remote role whose city is "London" never contains the word
 *  Remote, so a filter that allows Remote drops it. Hybrid stays city-only:
 *  the office is still the place. Append once, and skip when a segment already
 *  says remote ("Remote — Europe").
 *  @param {any} categories
 *  @param {unknown} workplaceType */
function resolveLocation(categories, workplaceType) {
  const merged = resolveRawPlaces(categories);
  const remote = typeof workplaceType === 'string' && workplaceType.trim().toLowerCase() === 'remote';
  if (remote && !merged.some(m => REMOTE_WORD_RE.test(m))) merged.push('Remote');
  return merged.join('; ');
}

/**
 * The text the description filters (content_filter, its by_title_keyword
 * gates, visa_filter) match against: the same four parts browser-extract's
 * normalizeLeverJob() builds a JD from, in page order. `descriptionPlain` alone
 * is the intro only; the requirements live in `lists`, the pay section in
 * `salaryDescriptionPlain` and the trailing copy in `additionalPlain`, all
 * already in this board-wide payload. The pay section is free text: most
 * boards put a pay range or a pay-transparency note there, but some put the
 * whole responsibilities and requirements block in it. Lever can leave a
 * plain-text field empty while still providing its HTML counterpart
 * (`description`, `salaryDescription`, `additional`).
 *
 * Exported for tests.
 *
 * @param {any} j - one posting from the v0 postings list
 * @returns {string}
 */
export function leverDescription(j) {
  const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.trim() : '');
  const intro = str(j?.descriptionPlain) || htmlToText(j?.description);
  const lists = Array.isArray(j?.lists)
    ? j.lists.map((/** @type {any} */ l) => [str(l?.text), htmlToText(l?.content)].filter(Boolean).join('\n'))
    : [];
  const pay = str(j?.salaryDescriptionPlain) || htmlToText(j?.salaryDescription);
  const closing = str(j?.additionalPlain) || htmlToText(j?.additional);
  return [intro, ...lists, pay, closing].filter(Boolean).join('\n\n');
}

// Annualization multipliers for Lever's salaryRange.interval values
// (lever/postings-api: salaryRange is { currency, interval, min, max }).
// Observed live on real boards: 'per-year-salary', 'per-hour-wage',
// 'per-month-salary', 'per-day-wage'. The rest follow Lever's
// per-{period}-{salary|wage} naming; an interval not in this table leaves
// salary off rather than guessing (same rule as ashby.mjs's
// INTERVAL_MULTIPLIERS lookup). Same annualization basis as
// Ashby: 40 h/week, 52 weeks/year, 5 days/week.
//
// Also seen on public boards (576-board sample, 2026-11-24) but left out on
// purpose: 'per-week-salary', 'bi-week-salary', 'semi-month-salary',
// 'bi-month-salary' and 'one-time'. They are rare, and many of their figures
// are in another unit (an hourly 16-20 under 'per-week-salary', a yearly
// 290000-322000 under 'bi-week-salary'). Annualized, those would turn into
// salaries that salary_filter wrongly rejects or accepts.
const LEVER_INTERVAL_MULTIPLIERS = {
  'per-hour-wage': 2080,
  'per-day-wage': 260,
  'per-week-wage': 52,
  'per-month-salary': 12,
  'per-year-salary': 1,
};

/**
 * Map a Lever posting's salaryRange to the Job.salary shape
 * ({ min, max, currency }, annualized), or undefined when the posting
 * carries no usable range. Follows parseCompensation() in ashby.mjs:
 * only a real number counts, a one-sided range fills the missing bound
 * from the other, bounds are ordered, and an unrecognised interval
 * leaves salary off. A range with no bound above 0 is no salary.
 *
 * Exported for tests.
 *
 * @param {any} j - one posting from the v0 postings list
 * @returns {{min: number, max: number, currency: string} | undefined}
 */
export function leverSalary(j) {
  const range = j?.salaryRange;
  if (!range || typeof range !== 'object') return undefined;
  // An interval naming an inherited Object property (e.g. 'constructor')
  // resolves to a truthy non-number, which would annualize to NaN in
  // Job.salary. Require a string interval that is an own property of the
  // table, the way ashby.mjs guards its INTERVAL_MULTIPLIERS lookup.
  if (typeof range.interval !== 'string' || !Object.hasOwn(LEVER_INTERVAL_MULTIPLIERS, range.interval)) return undefined;
  const multiplier = LEVER_INTERVAL_MULTIPLIERS[/** @type {keyof typeof LEVER_INTERVAL_MULTIPLIERS} */ (range.interval)];
  if (!multiplier) return undefined;
  /** @param {unknown} v */
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const minValue = num(range.min);
  const maxValue = num(range.max);
  // No usable bound, or no bound above 0. A { min: 0, max: 0 } range (seen
  // live) is a placeholder, not a salary: kept as salary { min: 0, max: 0 },
  // any salary_filter min would reject it and drop the job. A 0 floor under
  // a real maximum ("up to 150000") still counts.
  if ((minValue ?? 0) <= 0 && (maxValue ?? 0) <= 0) return undefined;
  const annualizedMin = minValue !== undefined ? minValue * multiplier : undefined;
  const annualizedMax = maxValue !== undefined ? maxValue * multiplier : undefined;
  const resolvedMin = /** @type {number} */ (annualizedMin ?? annualizedMax);
  const resolvedMax = /** @type {number} */ (annualizedMax ?? annualizedMin);
  const currency = typeof range.currency === 'string' ? range.currency.trim().toUpperCase() : '';
  return {
    min: Math.min(resolvedMin, resolvedMax),
    max: Math.max(resolvedMin, resolvedMax),
    currency,
  };
}

/** @type {Provider} */
export default {
  id: 'lever',

  detect(entry) {
    try {
      const apiUrl = resolveApiUrl(entry);
      return apiUrl ? { url: apiUrl } : null;
    } catch {
      return null;
    }
  },

  async fetch(entry, ctx) {
    const apiUrl = resolveApiUrl(entry);
    if (!apiUrl) throw new Error(`lever: cannot derive API URL for ${entry.name}`);
    assertLeverUrl(apiUrl);
    // A very large board (Shield AI: 10.7 MB with full descriptions) exceeds the
    // body cap in one response. The v0 API pages with limit/skip, so read it in
    // slices instead of giving the board up. A one-page probe (ctx.maxPages === 1)
    // goes straight to a single bounded page rather than downloading the full
    // response first.
    //
    // The paged walk ends only on proof the board is done (providers/_paginate.mjs):
    // an empty page, a short page, or a page of postings already seen. It used to
    // stop at 30 pages (3,000 postings), a 120-request budget and a 64 MiB
    // aggregate byte bound, each of which cut a bigger board.
    const boardSlug = new URL(apiUrl).pathname.match(/^\/v0\/postings\/([^/]+)\/?$/)?.[1] || '';
    /** @param {any} j */
    const toJob = (j) => {
      const places = resolvePlaces(j.categories);
      const country = typeof j.country === 'string' && j.country.trim() ? j.country.trim() : undefined;
      return {
        title: j.text || '',
        url: j.hostedUrl || '',
        company: entry.name,
        listingIdentity: boardSlug && typeof j.id === 'string' && j.id.trim()
          ? { ats_provider: 'lever', board_slug: boardSlug, posting_id: j.id }
          : undefined,
        location: resolveLocation(j.categories, j.workplaceType),
        ...(places.length > 0 ? { locations: places } : {}),
        ...(country ? { country } : {}),
        // Lever's v0 postings list ships the full description for free (same
        // payload, no per-job request) — enables scan.mjs content_filter.
        description: leverDescription(j),
        postedAt: typeof j.createdAt === 'number' ? j.createdAt : undefined,
        // Lever's salaryRange ({ currency, interval, min, max }) maps to
        // Job.salary annualized; an unknown interval or no usable number
        // leaves salary off rather than guessing (#6907).
        salary: leverSalary(j),
        // Lever's posting uuid; the v0 board API exposes no employer requisition
        // field, so requisitionId stays unset rather than being inferred.
        externalId: coerceId(j.id),
        ...workplaceField(j.workplaceType),
        // `categories.commitment` is free text each employer writes ("Full-time",
        // "Internship", "Fixed-Term", "Contractor"). "Permanent" states the term,
        // not the type, and is left off with anything else unrecognized.
        ...employmentTypeField(j.categories?.commitment),
        ...departmentTeamFields(j.categories?.department, j.categories?.team),
      };
    };
    /** @returns {Promise<{ jobs: any[], truncated: import('./_paginate.mjs').WalkTruncation | null }>} */
    const readPaged = async () => {
      const PAGE = 100;
      const MIN_PAGE = 10;
      // Per-response cap: a smaller page may use the whole 4 MiB, so a board of uniformly
      // large postings still fits once the page is small enough (60 KiB x 50 < 4 MiB).
      const PAGE_BYTES = 4 * 1024 * 1024;
      // Shrinks persist: once a page needed a smaller limit, later pages start there.
      let pageSize = PAGE;
      // A posting without a string id is keyed on its URL and title.
      const idOf = (/** @type {any} */ p) => (typeof p?.id === 'string' && p.id ? p.id : `${p?.hostedUrl ?? ''}|${p?.text ?? ''}`);
      /** @param {number} skip */
      const fetchPage = async (skip) => {
        // A page over the body cap is retried at the same offset with a smaller
        // limit; halving from 100 to MIN_PAGE bounds the retries (4 at most).
        // The pause between pages is paginate()'s (delayMs below); a shrink
        // retry at the same offset pauses here.
        for (let shrinks = 0; ; shrinks++) {
          if (shrinks > 0) await sleep(PAGE_DELAY_MS, ctx);
          const limit = pageSize;
          const pageUrl = new URL(apiUrl);
          pageUrl.searchParams.set('limit', String(limit));
          pageUrl.searchParams.set('skip', String(skip));
          let page;
          try {
            page = await fetchJsonWithRetry(ctx, assertLeverUrl(pageUrl.href), { redirect: 'error', timeoutMs: LEVER_TIMEOUT_MS, maxBytes: PAGE_BYTES });
          } catch (err) {
            if (/** @type {any} */ (err)?.code === 'response_too_large' && pageSize > MIN_PAGE) {
              pageSize = Math.max(MIN_PAGE, Math.floor(pageSize / 2));
              continue;
            }
            throw err;
          }
          // A changed API or a server that ignores `limit` is not a transient
          // failure: it fails the board on the first page and is a reported
          // 'malformed-page' partial read later.
          if (!Array.isArray(page)) throw malformedPage(`lever: ${entry.name} returned a non-array page (${typeof page}) for skip=${skip}`);
          if (page.length > limit) throw malformedPage(`lever: ${entry.name} returned ${page.length} postings for limit=${limit}`);
          // A short page is the last one; an empty page ends the walk on its own.
          // Mapped here, page by page: a raw posting carries its description in
          // several forms, and holding every one until the walk ends kept a board
          // too big for one response in memory several times over.
          return { rows: page, items: parsePage(() => page.map((p) => ({ id: idOf(p), job: toJob(p) }))), next: page.length < limit ? null : skip + page.length };
        }
      };
      // Progress is keyed on the raw posting id; one without a usable id is
      // keyed by its whole-row fingerprint (paginate's fallback).
      // A walk that nears the board's watchdog deadline stops there and keeps
      // what it read, reported partial ('deadline'), instead of losing it all.
      const walk = await paginate(ctx, entry, { start: 0, fetchPage, idOf: (kept) => kept.id, rowId: (/** @type {any} */ p) => p?.id, delayMs: PAGE_DELAY_MS });
      if (walk.error) {
        // A later page that fails after retries keeps the postings already read,
        // reported as a partial read (first-page failures always throw).
        console.warn(`[lever] ${entry.name}: the page at skip=${walk.items.length} failed (${/** @type {any} */ (walk.error)?.message || walk.error}); keeping the ${walk.items.length} posting(s) already read.`);
      }
      return { jobs: walk.items.map((kept) => kept.job), truncated: walk.truncated };
    };
    /** @type {any[]} */
    let mapped;
    /** @type {import('./_paginate.mjs').WalkTruncation | null} */
    let truncated = null;
    if (ctx.maxPages === 1) {
      ({ jobs: mapped, truncated } = await readPaged());
    } else {
      let json;
      let tooLarge = false;
      try {
        json = await ctx.fetchJson(apiUrl, { redirect: 'error', timeoutMs: LEVER_TIMEOUT_MS });
      } catch (err) {
        if (/** @type {any} */ (err)?.code !== 'response_too_large') throw err;
        tooLarge = true;
      }
      if (tooLarge) {
        ({ jobs: mapped, truncated } = await readPaged());
      } else {
        // [] is an empty board; any other body is a changed or failing API and must
        // not read as "no open roles" (ADDING_A_PROVIDER.md, "Defensive parsing").
        // readPaged() makes the same check page by page.
        if (!Array.isArray(json)) {
          const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
          throw new Error(`lever: unexpected response for ${entry.name} — expected an array of postings, got: [${got}]`);
        }
        mapped = json.map(toJob);
      }
    }
    return reportWalks(mapped, 'lever', entry.name, [truncated]);
  },
};
