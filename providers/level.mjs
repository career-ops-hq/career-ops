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
// 2026-12-03):
//
//   /feeds/jobs/recent.xml  Jobs posted in the last 7 days, one file.
//                            4,506 jobs / ~40 MB on 2026-12-03 (the feeds
//                            page warns it can exceed 50 MB on busy weeks).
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
// WHY recent.xml, NOT THE FULL INVENTORY. The full catalogue is 16 parts of
// ~11 MB each (~29,000 jobs, ~200 MB with descriptions) or one ~186 MB
// file — not a bounded read for a zero-token local scanner, and the operator
// confirmed the recent file is the routine-fetch path ("Recent jobs (start
// here for routine fetches)"). A scan runs regularly, so the last 7 days is
// the working set; the provider reads exactly one request per scan. The
// level 1-4 marker is the board's own AI-involvement classifier, not a
// ranking signal, and it maps to no `Job` field, so it is not carried.
//
// FEED SHAPE (measured 2026-12-03, 4,506 jobs). Each `<job id="…">` holds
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

import { fetchTextStream } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { employmentTypeField } from './_employment-type.mjs';

/** The 7-day feed: one request, the whole working set. */
export const LEVEL_FEED_URL = 'https://jobsbylevel.com/feeds/jobs/recent.xml';
// The whole transfer: ~40 MB on 2026-12-03, over 50 MB on busy weeks.
export const LEVEL_FEED_TIMEOUT_MS = 5 * 60_000;
export const LEVEL_FEED_MAX_BYTES = 128 * 1024 * 1024;
// One `<job>` has been seen at up to about 44 KB in the workable feed; the
// Level descriptions run to a few KB, so this is headroom, not a limit a
// real posting approaches.
const MAX_FEED_JOB_CHARS = 1024 * 1024;
// A 7-day feed holds about 4,500 jobs (2026-12-03); past this the feed's
// shape has changed, and failing loud beats silently returning a partial
// board as complete.
export const LEVEL_MAX_KEPT_JOBS = 10_000;

const FEED_ROOT_OPEN = '<jobs>';
const FEED_ROOT_CLOSE = '</jobs>';
const FEED_JOB_CLOSE = '</job>';
// Between jobs only a tail this long is kept: enough to finish any of these
// tags when a chunk ends inside it.
const FEED_TAIL_CHARS = Math.max(FEED_ROOT_OPEN.length, FEED_ROOT_CLOSE.length, FEED_JOB_CLOSE.length) - 1;

/**
 * The text of one child element of a feed `<job>`: its CDATA sections joined,
 * any text outside them entity-decoded, trimmed. Empty when the element is
 * absent. (Mirrors workable.mjs's `readFeedField` for the same feed shape.)
 * @param {string} block
 * @param {string} name
 */
export function readLevelField(block, name) {
  const inner = tagInner(block, name);
  if (inner === null) return '';
  return readFieldInner(inner, true);
}

/**
 * Like {@link readLevelField} but without the final trim: the posting id is
 * read through this, because the identity must never be trimmed — a padded
 * id is unusable, not a clean id with whitespace removed.
 * @param {string} block
 * @param {string} name
 */
function readLevelFieldRaw(block, name) {
  const inner = tagInner(block, name);
  if (inner === null) return '';
  return readFieldInner(inner, false);
}

/**
 * @param {string} inner
 * @param {boolean} trim
 */
function readFieldInner(inner, trim) {
  let out = '';
  let pos = 0;
  while (pos < inner.length) {
    if (inner.startsWith('<![CDATA[', pos)) {
      const end = inner.indexOf(']]>', pos + 9);
      if (end === -1) break;
      out += inner.slice(pos + 9, end);
      pos = end + 3;
      continue;
    }
    const next = inner.indexOf('<', pos);
    if (next === -1) {
      out += decodeEntities(inner.slice(pos));
      break;
    }
    out += decodeEntities(inner.slice(pos, next));
    pos = next;
    if (!inner.startsWith('<![CDATA[', pos)) break; // the closing tag, or markup the feed does not use
  }
  return trim ? out.trim() : out;
}

/**
 * Raw inner XML of the first `<name>…</name>` in `block`, or null when absent.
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
  const rawMin = toFiniteNumber(readLevelField(block, 'salary_min'));
  const rawMax = toFiniteNumber(readLevelField(block, 'salary_max'));
  if (rawMin === undefined && rawMax === undefined) return {};
  const frequency = readLevelField(block, 'salary_frequency').toLowerCase();
  const pay = PAY_PERIODS[frequency];
  if (!pay) return {};
  const min = (rawMin ?? rawMax) * pay.factor;
  const max = (rawMax ?? rawMin) * pay.factor;
  const currency = readLevelField(block, 'salary_currency').toUpperCase();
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
  const title = readLevelField(block, 'title');
  const company = readLevelField(block, 'company');
  const pageUrl = canonicalLevelUrl(readLevelField(block, 'url'))
    || canonicalLevelUrl(readLevelField(block, 'link'));
  const url = httpsUrl(readLevelField(block, 'apply_url')) || pageUrl;
  if (!title || !url) return null;

  const locationInner = tagInner(block, 'location');
  const city = locationInner === null ? '' : readLevelField(locationInner, 'city');
  const country = readLevelField(block, 'country');
  const postedAt = toEpochMs(readLevelField(block, 'date'));
  const description = htmlToText(readLevelField(block, 'description'));
  const id = cleanPostingId(readLevelFieldRaw(block, 'id'));

  /** @type {import('./_types.js').Job} */
  const job = {
    title,
    url,
    company,
    location: city,
    ...employmentTypeField(readLevelField(block, 'contract_type')),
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
  if (readLevelField(block, 'remote') === '1') job.workplaceType = 'remote';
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
        const end = buf.indexOf(FEED_JOB_CLOSE, start);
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
 * Read the 7-day feed and return its postings.
 *
 * One request, streamed: the document is ~40 MB, so it is parsed one `<job>`
 * at a time and only the parsed postings fill memory. Throws, so the caller
 * keeps nothing from a bad read, when the response is not the feed (no
 * `<jobs>` root), when it ends before `</jobs>` (a body cut short would
 * otherwise read as a smaller feed), when a `<job>` never closes, and when
 * more than `maxKeptJobs` jobs pass the parse (the kept postings, not the
 * download, are what fills memory).
 *
 * @param {{
 *   fetchStream?: typeof fetchTextStream,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   maxKeptJobs?: number,
 * }} [opts]
 */
export async function loadLevelFeed({
  fetchStream = fetchTextStream,
  timeoutMs = LEVEL_FEED_TIMEOUT_MS,
  maxBytes = LEVEL_FEED_MAX_BYTES,
  maxKeptJobs = LEVEL_MAX_KEPT_JOBS,
} = {}) {
  const jobs = [];
  let rows = 0;
  const splitter = createLevelFeedSplitter((block) => {
    rows++;
    const job = parseLevelJob(block);
    if (!job) return;
    if (jobs.length >= maxKeptJobs) {
      throw new Error(`level feed: more than ${maxKeptJobs} jobs in the 7-day feed; the feed shape has changed`);
    }
    jobs.push(job);
  });

  // A fixed literal URL, so there is no host to check before the request;
  // redirect: 'error' keeps the response on that host.
  await fetchStream(LEVEL_FEED_URL, { timeoutMs, maxBytes, redirect: 'error' }, (text) => { splitter.push(text); });
  if (!splitter.sawRoot) {
    throw new Error('level feed: unexpected response — no <jobs> element');
  }
  if (!splitter.sawRootEnd) {
    throw new Error(`level feed: the response ended before </jobs> after ${rows} <job> rows; the feed was cut short`);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'level',

  detect(entry) {
    return entry?.provider === 'level' ? { url: LEVEL_FEED_URL } : null;
  },

  async fetch(entry, ctx) {
    // A single-document feed: one request whether the caller is a scan or a
    // liveness probe, so ctx.maxPages has nothing to paginate. A fetchStream
    // rejection propagates unwrapped — there is no per-page catch to swallow
    // it — so a probe reads it as the board's own failure, not "missing".
    const stream = ctx?.fetchStream ?? fetchTextStream;
    return loadLevelFeed({ fetchStream: stream });
  },
};
