/**
 * posting-facts.mjs - what the files already know about one posting: the day
 * the scan first saw it, the board's own posting date, whether it was listed
 * again, and the last liveness verdict. Read by the web; no network, no clock.
 *
 * The liveness verdicts live in data/liveness-checks.tsv (url, checked_at,
 * result, code), one row per posting, written by check-liveness.mjs. A
 * conclusive verdict (`active` or `expired`) is the answer. An `uncertain` or
 * unreadable result says nothing about the posting, so it never replaces a
 * conclusive answer, however old. It is kept, with its code, only while the
 * posting has no conclusive answer, so the Today page can say a check ran and
 * could not tell instead of "Not checked" (#8824); the next conclusive verdict
 * replaces it. checked_at is the local observation time with its UTC offset
 * (YYYY-MM-DDTHH:MM:SS+HH:MM), an older stamp without the offset, or a bare
 * day. Two sweeps can commit out of order, so an older observation never
 * replaces a newer one of the same kind. Only an uncertain row carries the
 * code column; a three-column file from an older version still reads. An open
 * posting whose own url is gone has a fifth column, posting_url: the address
 * the check confirmed it at (url stays the key).
 */

import { scanHistoryCell, scanHistoryDataLines } from './scan-history-columns.mjs';
import { parseDate } from './parse-date.mjs';
import { isClosureEvidence } from '../liveness-core.mjs';
import { normalizeUrl } from '../url-key.mjs';
import { detectReposts, loadAggregatorCompanies } from '../detect-reposts.mjs';

export { loadAggregatorCompanies };

const LIVENESS_HEADER = 'url\tchecked_at\tresult\tcode';

const validDay = (value) => (parseDate(String(value ?? '').trim()) ? String(value).trim() : '');

// YYYY-MM-DD, or YYYY-MM-DDTHH:MM:SS local time with an optional UTC offset.
const validStamp = (value) => {
  const v = String(value ?? '').trim();
  const m = /^(\d{4}-\d{2}-\d{2})(T([01]\d|2[0-3]):[0-5]\d:[0-5]\d([+-]([01]\d|2[0-3]):[0-5]\d)?)?$/.exec(v);
  return m && validDay(m[1]) ? v : '';
};

// Real-time order. A stamp without an offset, or a bare day, reads as local time.
const instant = (stamp) => Date.parse(stamp.length === 10 ? `${stamp}T00:00:00` : stamp);

const RESULTS = new Set(['active', 'expired', 'uncertain']);
const conclusive = (result) => result === 'active' || result === 'expired';

// A verdict code is a short machine token (`blocked`, `insufficient_content`).
// Anything else is dropped rather than written into a TSV cell.
const validCode = (value) => {
  const v = String(value ?? '').trim();
  return /^[a-z0-9_]{1,64}$/i.test(v) ? v : '';
};

// Only an open posting has another address to read it at.
const openAt = (result, value) => {
  const url = result === 'active' ? String(value ?? '').trim() : '';
  return /^https:\/\/\S+$/.test(url) ? url : '';
};

// True when `next` should replace `prev` for one posting. A conclusive verdict
// beats an uncertain one whatever their times; between two of the same kind
// the later observation wins, and a tie goes to the one read last.
function supersedes(next, prev) {
  if (!prev) return true;
  const a = conclusive(next.result);
  const b = conclusive(prev.result);
  if (a !== b) return a;
  return instant(next.at) >= instant(prev.at);
}

// The winning row per normalized URL, with the raw URL it was written under.
function readLog(text) {
  const out = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('url\t')) continue;
    const [url, stamp, result, code, postingUrl] = line.split('\t');
    const key = normalizeUrl(url ?? '');
    const at = validStamp(stamp);
    if (!key || !at || !RESULTS.has(result)) continue;
    const row = { url, result, at, code: result === 'uncertain' ? validCode(code) : '', postingUrl: openAt(result, postingUrl) };
    if (supersedes(row, out.get(key))) out.set(key, row);
  }
  return out;
}

/**
 * @param {string|null|undefined} text raw data/liveness-checks.tsv
 * @returns {Map<string, {result: 'active'|'expired'|'uncertain', day: string, at: string, code?: string, postingUrl?: string}>}
 *   keyed by normalized url; `code` is set on an uncertain entry only ('' when unknown),
 *   `postingUrl` on an open one confirmed at another address
 */
export function parseLivenessLog(text) {
  const out = new Map();
  for (const [key, { result, at, code, postingUrl }] of readLog(text)) {
    const entry = { result, day: at.slice(0, 10), at, ...(postingUrl ? { postingUrl } : {}) };
    out.set(key, result === 'uncertain' ? { ...entry, code } : entry);
  }
  return out;
}

/**
 * New log text with this run's verdicts applied. Pure: the caller reads the
 * file, writes the result, and holds the lock. An `expired` verdict that is
 * not closure evidence (an unreadable page) is stored as uncertain, with its
 * code, like any other inconclusive result.
 *
 * @param {string|null|undefined} text current log text
 * @param {{url?: string, result?: string, code?: string, postingUrl?: string, checkedAt?: string}[]} verdicts
 * @param {string} day YYYY-MM-DD the check ran, for a verdict with no checkedAt
 * @returns {string}
 */
export function mergeLivenessLog(text, verdicts, day) {
  const state = readLog(text);
  for (const verdict of verdicts ?? []) {
    const url = typeof verdict?.url === 'string' ? verdict.url.trim() : '';
    const key = normalizeUrl(url);
    const at = validStamp(verdict?.checkedAt) || validDay(day);
    // A tab or line break would split the row and could forge a verdict.
    if (!key || !at || /[\t\r\n]/.test(url)) continue;
    let row;
    if (verdict.result === 'active') row = { url, result: 'active', at, code: '', postingUrl: openAt('active', verdict.postingUrl) };
    else if (isClosureEvidence(verdict)) row = { url, result: 'expired', at, code: '', postingUrl: '' };
    else if (verdict.result === 'uncertain' || verdict.result === 'expired') {
      row = { url, result: 'uncertain', at, code: validCode(verdict.code), postingUrl: '' };
    } else continue;
    if (supersedes(row, state.get(key))) state.set(key, row);
  }
  const lines = [...state.values()].map(({ url, at, result, code, postingUrl }) => {
    const row = `${url}\t${at}\t${result}`;
    if (postingUrl) return `${row}\t\t${postingUrl}`;
    return result === 'uncertain' ? `${row}\t${code}` : row;
  });
  const header = [...state.values()].some((row) => row.postingUrl) ? `${LIVENESS_HEADER}\tposting_url` : LIVENESS_HEADER;
  return `${[header, ...lines].join('\n')}\n`;
}

/**
 * @param {string|null|undefined} scanHistoryText raw data/scan-history.tsv
 * @param {string|null|undefined} livenessText raw data/liveness-checks.tsv
 * @param {{aggregators?: Map<string, string[]>|Set<string>|null, relisting?: boolean}} [options]
 *   `aggregators`: companies `detectReposts` skips, see loadAggregatorCompanies.
 *   `relisting: false` skips the new-URL marks, when that list is unknown
 * @returns {Map<string, {firstSeen: string, postedAt: string, repostedAt: string, relisted?: true, check: {result: string, day: string, code?: string}|null}>}
 *   `relisted` is set when the role was listed again under this newer URL
 */
export function postingFactsIndex(scanHistoryText, livenessText, { aggregators = null, relisting = true } = {}) {
  const index = new Map();
  const seen = new Map();
  // The history grows by thousands of rows a scan, on a few hundred days. Read
  // only the cells used here, and check each distinct day once.
  const listings = []; // the `added` rows, in the shape detectReposts reads
  const firstListed = new Map(); // url key -> earliest `added` day
  const dates = new Map();
  const checked = new Map();
  const dayIn = (line, column) => {
    const cell = scanHistoryCell(line, column);
    if (!checked.has(cell)) checked.set(cell, validDay(cell));
    return checked.get(cell);
  };
  for (const line of scanHistoryDataLines(scanHistoryText)) {
    const key = normalizeUrl(scanHistoryCell(line, 'url'));
    if (!key) continue;
    const facts = index.get(key) ?? { firstSeen: '', postedAt: '', repostedAt: '', check: null };
    const day = dayIn(line, 'first_seen');
    if (day && (!facts.firstSeen || day < facts.firstSeen)) facts.firstSeen = day;
    const posted = dayIn(line, 'posted_at');
    if (posted && !facts.postedAt) facts.postedAt = posted;
    index.set(key, facts);
    const track = seen.get(key) ?? { posted: [], added: [] };
    const status = scanHistoryCell(line, 'status').trim();
    if (status !== 'skipped_dup') {
      if (posted) track.posted.push(posted);
      if (day && status === 'added') track.added.push(day);
    }
    seen.set(key, track);
    if (day && (status || 'added') === 'added') {
      if (!dates.has(day)) dates.set(day, parseDate(day));
      listings.push({
        url: key,
        date: dates.get(day),
        dateStr: day,
        status: 'added',
        title: scanHistoryCell(line, 'title'),
        company: scanHistoryCell(line, 'company'),
        normCompany: scanHistoryCell(line, 'normalized_company').trim(),
      });
      if (!firstListed.has(key) || day < firstListed.get(key)) firstListed.set(key, day);
    }
  }
  // Reposted: the board's newest posting date when it is later than the first
  // one it gave; with no board dates, the newest `added` sighting when it is
  // later than the first. skipped_dup rows are not new listings.
  for (const [key, { posted, added }] of seen) {
    // The first posting is dated from the listings that count, like the repost.
    index.get(key).postedAt = posted.length ? [...posted].sort()[0] : '';
    const days = posted.length ? posted : added;
    if (days.length < 2) continue;
    const sorted = [...days].sort();
    if (sorted[sorted.length - 1] > sorted[0]) index.get(key).repostedAt = sorted[sorted.length - 1];
  }
  // Listed again under a new URL: detect-reposts.mjs decides what is one role
  // (window, minimum span, same source, aggregators). Only the listings after
  // the first one are marked, dated by the board when it gave a later day.
  const clusters = relisting ? detectReposts(listings, undefined, undefined, aggregators) : [];
  for (const { firstSeen, appearances } of clusters) {
    for (const { url } of appearances) {
      const listed = firstListed.get(url);
      if (listed <= firstSeen) continue;
      const facts = index.get(url);
      const date = facts.postedAt > firstSeen ? facts.postedAt : listed;
      if (date > facts.repostedAt) facts.repostedAt = date;
      facts.relisted = true;
    }
  }
  for (const [key, { result, day, code }] of parseLivenessLog(livenessText)) {
    const facts = index.get(key) ?? { firstSeen: '', postedAt: '', repostedAt: '', check: null };
    facts.check = result === 'uncertain' ? { result, day, code } : { result, day };
    index.set(key, facts);
  }
  return index;
}

/**
 * @param {ReadonlyMap<string, object>} index
 * @param {unknown} url
 */
export function postingFactsForUrl(index, url) {
  if (!index || typeof url !== 'string' || !url) return null;
  const key = normalizeUrl(url);
  return key ? index.get(key) ?? null : null;
}
