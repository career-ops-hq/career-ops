// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Level provider: jobsbylevel.com, a job board for roles that involve AI
// work, each posting carrying a level marker (1-4) for how much the role
// involves AI work. A `job_boards:` feed. Wire it in with `provider: level`
// (explicit-only `detect()` — the feed is board-wide, there is no per-entry
// URL to claim).
//
//   - name: Level
//     provider: level
//     enabled: true
//
// PUBLIC XML FEED, NO AUTH. The board publishes a static XML feed with no
// key, cookie or session (`https://jobsbylevel.com/feeds`, measured
// 2026-12-07):
//
//   /feeds/jobs/1.xml … /feeds/jobs/16.xml  The full catalogue, split into
//   16 parts that together hold every job exactly once. ~62,000 jobs /
//   ~560 MB total (operator index, 2026-12-07); a part runs to ~35 MB,
//   some past 30 MB — which is why a 128-file split exists for aggregators
//   with a file-size cap. Each part is its own `<jobs>` document, read in
//   its own streamed request with its own byte ceiling.
//
//   /feeds/jobs/recent.xml  Jobs posted in the last 7 days, one file
//   (~40 MB). The operator's routine-fetch path ("Recent jobs (start here
//   for routine fetches)") — NOT read here: a provider must cover the full
//   inventory, so this provider reads the 16 catalogue parts instead.
//   A job always stays in the same part file, so the parts can be fetched
//   one after another without any job being missed or counted twice.
//
// SOURCE INDEXING POLICY (proposal #4241, provider PR invited 2026-11-11).
// Operator: Level (jobsbylevel.com), founder-submitted with a role contact
// at the source's own domain (`contact@jobsbylevel.com`); the operator
// declaration is verified out-of-band before listing, per CONTRIBUTING.
// Rule 1: real, employer-attributed offers, free for candidates; the
// undisclosed-employer ("listed on behalf of a partner company") rows the
// last measurement found are now excluded from the feed's `published` count
// and counted separately in each file's footer. Rule 2: `apply_url` is the
// employer's own application URL (98.8-99.1% of jobs, all `https:`), so it
// is `Job.url`; the Level page is the fallback. Rule 3: the feed has no
// promoted / sponsored / featured / boost field, every file is sorted by
// job `id`, and the ordering rule is published at /feeds — paid postings
// neither move a job nor add one. Rule 6: `robots.txt` carries a dedicated
// `User-Agent: career-ops` block with `Allow: /feeds/` (the `*` block still
// disallows the feed); this provider sends the shared career-ops UA, so
// that block is the one that applies.
//
// WHY THE 16 PARTS, NOT recent.xml. The full catalogue is the complete
// inventory of live jobs, and the Source Indexing Policy asks a provider to
// cover it: a posting older than seven days is never in recent.xml, and a
// scan that runs more than seven days after a posting is published cannot
// discover it there either. One ~186 MB file is not a bounded read for a
// zero-token local scanner, but 16 parts are: each part is its own request
// with its own byte ceiling and timeout, and only the parsed postings fill
// memory. A scan runs regularly, so the last 7 days is the working set for
// most boards — but the working set is not the inventory, and this provider
// reads the inventory. The level 1-4 marker is the board's own
// AI-involvement classifier, not a ranking signal, and it maps to no `Job`
// field, so it is not carried.
//
// FEED SHAPE (measured 2026-12-03 on recent.xml; the catalogue parts carry
// the same `<jobs>/<job>` format). Each `<job id="…">` holds
// `id`, `title`, `url` + `link` (the Level page, with `utm_*` tracking
// params — stripped here), `company`, `company_url`, `apply_url`,
// `level` / `level_label`, `location` (`<city>` + `<country>` children),
// `country`, `remote` (`1` when remote), `category`, `contract_type`,
// `date` (ISO 8601), `salary_min` / `salary_max` / `salary_currency` /
// `salary_frequency` (only `year` seen; 1,585 of 4,506 carry a salary) and
// `description` (HTML). Ids are sorted ascending and unique across the
// file; 13 of 4,506 jobs carry no `apply_url` and fall back to the Level
// page. Every value sits in CDATA. The document is large, so it is read
// with `fetchTextStream` and parsed one `<job>` at a time (the workable
// feed's shape); only the parsed postings fill memory.

import { fetchTextStream, isRetryableError, parseRetryAfterMs, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { readFeedField } from './workable.mjs';

/** The catalogue, split into 16 parts: each part its own request + byte ceiling. */
export const LEVEL_CATALOGUE_PARTS = 16;
export function levelFeedPartUrl(part) {
  return `https://jobsbylevel.com/feeds/jobs/${part}.xml`;
}
export const LEVEL_CATALOGUE_URLS = Array.from(
  { length: LEVEL_CATALOGUE_PARTS },
  (_, i) => levelFeedPartUrl(i + 1),
);
// One request per part, so the timeout applies per part, not to the whole
// catalogue: the old single-file value, kept.
export const LEVEL_FEED_TIMEOUT_MS = 5 * 60_000;
// Per part, not for the whole read: a part runs to ~35 MB (some past 30 MB,
// 2026-12-07), so this is ~2x the largest seen part, not a limit a real
// part approaches.
export const LEVEL_FEED_PART_MAX_BYTES = 64 * 1024 * 1024;
// One `<job>` has been seen at up to about 44 KB in the workable feed; the
// Level descriptions run to a few KB, so this is headroom, not a limit a
// real posting approaches.
const MAX_FEED_JOB_CHARS = 1024 * 1024;
// The catalogue holds about 62,000 jobs (61,830 in the operator's index,
// 2026-12-07); past this the feed's shape has changed, and failing loud
// beats silently returning a partial board as complete.
export const LEVEL_MAX_KEPT_JOBS = 100_000;

const FEED_ROOT_OPEN = '<jobs>';
const FEED_ROOT_CLOSE = '</jobs>';
const FEED_JOB_CLOSE = '</job>';
const FEED_CDATA_OPEN = '<![CDATA[';
const FEED_CDATA_CLOSE = ']]>';
// Between jobs only a tail this long is kept: enough to finish any of these
// tags when a chunk ends inside it.
const FEED_TAIL_CHARS = Math.max(FEED_ROOT_OPEN.length, FEED_ROOT_CLOSE.length, FEED_JOB_CLOSE.length, FEED_CDATA_OPEN.length, FEED_CDATA_CLOSE.length) - 1;

// Bounded retry for one catalogue part (ADDING_A_PROVIDER.md): 429, any 5xx
// and transport errors, exponential backoff + jitter, a Retry-After honoured
// but clamped — the shared policy defaults. A part is ~35 MB, so a transient
// 503 on part 16 must not discard the 15 parts already read.
export const LEVEL_PART_MAX_RETRIES = 2;
const LEVEL_PART_RETRY_BASE_DELAY_MS = 500;
const LEVEL_PART_RETRY_MAX_DELAY_MS = 8_000;

/**
 * Raw inner XML of the first `<name>…</name>` in `block`, or null when absent.
 * Still local: `readFeedField` cannot reach a nested element (the `<city>`
 * inside `<location>`), so the location is opened here and its children are
 * read with `readFeedField`.
 * @param {string} block
 * @param {string} name
 */
function tagInner(block, name) {
  const start = block.indexOf(`<${name}>`);
  if (start === -1) return null;
  const contentStart = start + name.length + 2;
  const end = block.indexOf(`</${name}>`, contentStart);
  if (end === -1) return null;
  return block.slice(contentStart, end);
}

// NaN-safe Date.parse - `|| undefined` would also coerce a valid epoch 0.
function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function toFiniteNumber(value) {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** An absolute `https:` URL, or undefined when the value is not one. */
function httpsUrl(value) {
  if (!value) return undefined;
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return undefined;
  }
  return parsed.protocol === 'https:' ? parsed.href : undefined;
}

/**
 * The Level posting page for a feed URL, with the `utm_*` tracking params
 * stripped. Host-locked: a feed URL pointing anywhere else is not a Level
 * page and is refused, so it can never become the posting URL.
 */
function canonicalLevelUrl(value) {
  const url = httpsUrl(value);
  if (!url) return undefined;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.hostname !== 'jobsbylevel.com') return undefined;
  return `${parsed.origin}${parsed.pathname}`;
}

/**
 * The feed's posting id, usable as `externalId` / `listingIdentity`. The
 * guide forbids trimming or case-folding the identity, so a padded id or
 * one carrying a control character makes the identity unusable instead.
 */
function cleanPostingId(value) {
  if (typeof value !== 'string' || value === '' || value !== value.trim()) return undefined;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return value;
}

// Pay period → annualized multiplier. The feed states `salary_frequency`
// per posting; only `year` has been seen live (1,607 of 1,607 salaried rows
// on 2026-12-03), the rest is the standard annualization so a future
// monthly / weekly / daily / hourly row still reads as an annual figure.
const PAY_PERIODS = {
  year: { period: 'year', factor: 1 },
  annually: { period: 'year', factor: 1 },
  annual: { period: 'year', factor: 1 },
  month: { period: 'month', factor: 12 },
  monthly: { period: 'month', factor: 12 },
  week: { period: 'week', factor: 52 },
  weekly: { period: 'week', factor: 52 },
  day: { period: 'day', factor: 260 },
  daily: { period: 'day', factor: 260 },
  hour: { period: 'hour', factor: 2080 },
  hourly: { period: 'hour', factor: 2080 },
};

/**
 * The posting's salary, or `{}` when the feed states no usable figures.
 * `min` / `max` are annualized (a one-sided range fills from the other
 * bound, as most providers do); `posted` holds the as-posted bounds with
 * no fill; `period` is the normalized pay period. An unmapped frequency
 * states no period the filter can annualize against, so the salary is
 * left off rather than guessed.
 * @param {string} block
 */
function levelSalaryField(block) {
  const rawMin = toFiniteNumber(readFeedField(block, 'salary_min'));
  const rawMax = toFiniteNumber(readFeedField(block, 'salary_max'));
  if (rawMin === undefined && rawMax === undefined) return {};
  const frequency = readFeedField(block, 'salary_frequency').toLowerCase();
  const pay = PAY_PERIODS[frequency];
  if (!pay) return {};
  const min = (rawMin ?? rawMax) * pay.factor;
  const max = (rawMax ?? rawMin) * pay.factor;
  const currency = readFeedField(block, 'salary_currency').toUpperCase();
  const salary = { min, max, period: pay.period };
  if (currency) salary.currency = currency;
  const posted = {};
  if (rawMin !== undefined) posted.min = rawMin;
  if (rawMax !== undefined) posted.max = rawMax;
  if (Object.keys(posted).length > 0) salary.posted = posted;
  return { salary };
}

/**
 * One feed `<job>` as a normalized Job, or null when the row is malformed
 * (no title, or no usable URL — a row missing a required field is dropped,
 * never fatal to the board).
 * @param {string} block
 */
export function parseLevelJob(block) {
  const title = readFeedField(block, 'title');
  const company = readFeedField(block, 'company');
  const pageUrl = canonicalLevelUrl(readFeedField(block, 'url'))
    || canonicalLevelUrl(readFeedField(block, 'link'));
  // A self-linked apply_url is rejected before the selection, so the
  // tracking params go: the canonical page URL is the fallback (#4241).
  // An external employer URL still wins over the Level page.
  const applyUrl = httpsUrl(readFeedField(block, 'apply_url'));
  const selfLinked = applyUrl !== undefined && canonicalLevelUrl(applyUrl) !== undefined;
  const url = (!selfLinked ? applyUrl : undefined) || pageUrl;
  if (!title || !url) return null;

  const locationInner = tagInner(block, 'location');
  const city = locationInner === null ? '' : readFeedField(locationInner, 'city');
  const country = readFeedField(block, 'country');
  const postedAt = toEpochMs(readFeedField(block, 'date'));
  const description = htmlToText(readFeedField(block, 'description'));
  const id = cleanPostingId(readFeedField(block, 'id', { trim: false }));

  /** @type {import('./_types.js').Job} */
  const job = {
    title,
    url,
    company,
    location: city,
    ...employmentTypeField(readFeedField(block, 'contract_type')),
    ...levelSalaryField(block),
  };
  if (city) job.locations = [city];
  if (country) job.country = country;
  if (postedAt !== undefined) job.postedAt = postedAt;
  if (description) job.description = description;
  if (id) {
    job.externalId = id;
    job.listingIdentity = { ats_provider: 'level', board_slug: 'level', posting_id: id };
  }
  // The feed's dedicated `remote` flag states the work model. It is the one
  // field that says so; the city text is never read for it, so a "Hybrid"
  // city on a remote-flagged row still reads remote here.
  if (readFeedField(block, 'remote') === '1') job.workplaceType = 'remote';
  return job;
}

/** Index of the next `<job …>` open tag at or after `from`, or -1. */
function findJobStart(buf, from) {
  let at = buf.indexOf('<job', from);
  while (at !== -1) {
    const next = buf[at + 4];
    if (next === ' ' || next === '>') return at;
    at = buf.indexOf('<job', at + 4);
  }
  return -1;
}

/**
 * Index of the `</job>` that closes the job starting at `start`, or -1.
 * A literal `</job>` inside a description CDATA section is posting text,
 * not the end of the job. CDATA state is tracked, not counted: a literal
 * `<![CDATA[` inside a description CDATA is equally posting text, and
 * counting it as another opening delimiter breaks the balance for every
 * `</job>` after it, so the job never closes and the whole catalogue fails.
 * While inside CDATA only `]]>` is recognised.
 */
function findJobClose(buf, start) {
  let i = start;
  let inCdata = false;
  for (;;) {
    if (inCdata) {
      const close = buf.indexOf(FEED_CDATA_CLOSE, i);
      if (close === -1) return -1;
      i = close + FEED_CDATA_CLOSE.length;
      inCdata = false;
    } else {
      const open = buf.indexOf(FEED_CDATA_OPEN, i);
      const end = buf.indexOf(FEED_JOB_CLOSE, i);
      if (end === -1) return -1;
      if (open !== -1 && open < end) {
        i = open + FEED_CDATA_OPEN.length;
        inCdata = true;
      } else {
        return end;
      }
    }
  }
}

/**
 * Streaming splitter for the Level feed: feeds it text chunks and it calls
 * `onBlock` once per complete `<job>…</job>` element. Mirrors workable.mjs's
 * `createFeedJobSplitter` for the same one-big-document shape.
 * @param {(block: string) => void} onBlock
 */
export function createLevelFeedSplitter(onBlock) {
  let buf = '';
  let sawRoot = false;
  let sawRootEnd = false;
  return {
    /** @param {string} text */
    push(text) {
      buf += text;
      for (;;) {
        if (!sawRoot && buf.includes(FEED_ROOT_OPEN)) sawRoot = true;
        const start = findJobStart(buf, 0);
        if (start === -1) {
          // Only text between jobs is searched for the root's closing tag, so
          // a `</jobs>` inside a posting's CDATA never counts.
          if (sawRoot && buf.includes(FEED_ROOT_CLOSE)) sawRootEnd = true;
          buf = buf.slice(-FEED_TAIL_CHARS);
          return;
        }
        if (sawRoot && buf.slice(0, start).includes(FEED_ROOT_CLOSE)) sawRootEnd = true;
        const end = findJobClose(buf, start);
        if (end === -1) {
          if (buf.length - start > MAX_FEED_JOB_CHARS) {
            throw new Error(`level feed: a <job> element runs past ${MAX_FEED_JOB_CHARS} characters without a closing tag`);
          }
          buf = buf.slice(start);
          return;
        }
        onBlock(buf.slice(start, end + FEED_JOB_CLOSE.length));
        buf = buf.slice(end + FEED_JOB_CLOSE.length);
      }
    },
    get sawRoot() {
      return sawRoot;
    },
    /** True once the root's closing tag has arrived: the document was not cut short. */
    get sawRootEnd() {
      return sawRootEnd;
    },
  };
}

/**
 * Read one catalogue part and return its postings — but only after the part
 * passes validation, so a failed attempt leaves nothing behind for the next
 * attempt to inherit. A transient failure (429, any 5xx, a transport error)
 * retries with exponential backoff + jitter, a Retry-After honoured but
 * clamped; anything else — a non-429 4xx, a refused redirect, a body over
 * the cap, a timeout that already ran its full timer — throws at once.
 * A failure raised while parsing the streamed body (too many jobs, a job
 * that never closes) is deterministic: retrying would download the same
 * part again and fail the same way, so it is never retried. Nor is a part
 * that fails validation after the read (no `<jobs>` root, a body cut short).
 *
 * @param {string} url
 * @param {{
 *   fetchStream: typeof fetchTextStream,
 *   timeoutMs: number,
 *   maxBytes: number,
 *   maxKeptJobs: number,
 *   jobsSoFar: number,
 *   retries: number,
 * }} opts
 * @returns {Promise<{ jobs: Array<object>, rows: number }>}
 */
async function readCataloguePart(url, { fetchStream, timeoutMs, maxBytes, maxKeptJobs, jobsSoFar, retries }) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const partJobs = [];
    let partRows = 0;
    // A parse failure raised here is the attempt's own: stash it so the
    // catch below can tell it apart from a transport failure, which is
    // the only kind worth retrying.
    let parseError = null;
    const splitter = createLevelFeedSplitter((block) => {
      partRows++;
      const job = parseLevelJob(block);
      if (!job) return;
      if (jobsSoFar + partJobs.length >= maxKeptJobs) {
        throw new Error(`level feed: more than ${maxKeptJobs} jobs in the catalogue; the feed shape has changed`);
      }
      partJobs.push(job);
    });
    const onText = (text) => {
      try {
        splitter.push(text);
      } catch (err) {
        parseError = err;
        throw err;
      }
    };
    try {
      // A fixed literal URL, so there is no host to check before the request;
      // redirect: 'error' keeps the response on that host.
      await fetchStream(url, { timeoutMs, maxBytes, redirect: 'error' }, onText);
    } catch (err) {
      if (parseError) throw parseError;
      lastErr = err;
      if (attempt === retries || !isRetryableError(err)) throw err;
      const retryAfterMs = parseRetryAfterMs(err?.retryAfter);
      const backoff = Math.min(LEVEL_PART_RETRY_BASE_DELAY_MS * 2 ** attempt, LEVEL_PART_RETRY_MAX_DELAY_MS);
      const delayMs = retryAfterMs !== null
        ? Math.min(retryAfterMs, LEVEL_PART_RETRY_MAX_DELAY_MS * 4)
        : backoff + Math.random() * 250;
      await sleep(delayMs);
      continue;
    }
    if (!splitter.sawRoot) {
      throw new Error(`level feed: unexpected response from ${url} — no <jobs> element`);
    }
    if (!splitter.sawRootEnd) {
      throw new Error(`level feed: ${url} ended before </jobs> after ${partRows} <job> rows; the feed was cut short`);
    }
    return { jobs: partJobs, rows: partRows };
  }
  throw lastErr;
}

/**
 * Read the catalogue and return its postings.
 *
 * Sixteen requests, streamed: each part is a ~35 MB document, so it is
 * parsed one `<job>` at a time and only the parsed postings fill memory.
 * Each part retries transient failures (bounded, per part) and only joins
 * the result once it passes validation, so a 503 on part 16 does not
 * discard the 15 parts already read.
 * Throws, so the caller keeps nothing from a bad read, when a part's
 * response is not the feed (no `<jobs>` root), when it ends before
 * `</jobs>` (a body cut short would otherwise read as a smaller feed),
 * when a `<job>` never closes, and when more than `maxKeptJobs` jobs pass
 * the parse (the kept postings, not the download, are what fills memory).
 *
 * @param {{
 *   fetchStream?: typeof fetchTextStream,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   maxKeptJobs?: number,
 *   urls?: string[],
 *   retries?: number,
 * }} [opts]
 */
export async function loadLevelFeed({
  fetchStream = fetchTextStream,
  timeoutMs = LEVEL_FEED_TIMEOUT_MS,
  maxBytes = LEVEL_FEED_PART_MAX_BYTES,
  maxKeptJobs = LEVEL_MAX_KEPT_JOBS,
  urls = LEVEL_CATALOGUE_URLS,
  retries = LEVEL_PART_MAX_RETRIES,
} = {}) {
  const jobs = [];
  for (const url of urls) {
    const part = await readCataloguePart(url, { fetchStream, timeoutMs, maxBytes, maxKeptJobs, jobsSoFar: jobs.length, retries });
    jobs.push(...part.jobs);
  }
  return jobs;
}

// The entry's own limits, with the same validation rules lib/entry-timeout.mjs
// and lib/entry-response-cap.mjs apply to the ctx fetchers — which do not wrap
// fetchStream, so a stream-only provider reads the entry itself. The timeout
// and the byte ceiling apply per catalogue part, the way the defaults do.
const MAX_TIMER_MS = 2_147_483_647;

/** @param {{ name?: string, timeout_ms?: unknown }} entry */
function entryTimeoutMs(entry) {
  const raw = entry?.timeout_ms;
  if (raw === undefined || raw === null) return LEVEL_FEED_TIMEOUT_MS;
  if (!Number.isInteger(raw) || raw < 1 || raw > MAX_TIMER_MS) {
    console.error(
      `⚠️  ${entry?.name}: timeout_ms must be a whole number from 1 to ${MAX_TIMER_MS}, got ${JSON.stringify(raw)} — ignored`,
    );
    return LEVEL_FEED_TIMEOUT_MS;
  }
  return raw;
}

/** @param {{ name?: string, max_response_mb?: unknown }} entry */
function entryMaxBytes(entry) {
  const raw = entry?.max_response_mb;
  if (raw === undefined || raw === null) return LEVEL_FEED_PART_MAX_BYTES;
  const maxBytes = typeof raw === 'number' ? Math.floor(raw * 1024 * 1024) : NaN;
  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    console.error(
      `⚠️  ${entry?.name}: max_response_mb must be a positive number, got ${JSON.stringify(raw)} — ignored`,
    );
    return LEVEL_FEED_PART_MAX_BYTES;
  }
  return maxBytes;
}

/** @type {Provider} */
export default {
  id: 'level',

  detect(entry) {
    return entry?.provider === 'level' ? { url: LEVEL_CATALOGUE_URLS[0] } : null;
  },

  async fetch(entry, ctx) {
    // A multi-part feed: one request per catalogue part, so a probe reads
    // the first part only — verify-portals' and audit-portals' health probe
    // sets ctx.maxPages (1), the way paged providers cap at maxPages. A
    // probe reads with retries off, so a fetchStream rejection propagates
    // unwrapped — there is no per-part catch to swallow it — and the probe
    // reads it as the board's own failure, not "missing". A normal scan
    // retries each part (bounded, inside loadLevelFeed).
    const stream = ctx?.fetchStream ?? fetchTextStream;
    const rawCtxMaxPages = Number(ctx?.maxPages);
    const probing = typeof ctx?.maxPages === 'number' && Number.isFinite(rawCtxMaxPages) && rawCtxMaxPages > 0;
    const urls = probing
      ? LEVEL_CATALOGUE_URLS.slice(0, Math.max(1, Math.floor(rawCtxMaxPages)))
      : LEVEL_CATALOGUE_URLS;
    return loadLevelFeed({
      fetchStream: stream,
      timeoutMs: entryTimeoutMs(entry),
      maxBytes: entryMaxBytes(entry),
      urls,
      retries: probing ? 0 : LEVEL_PART_MAX_RETRIES,
    });
  },
};
