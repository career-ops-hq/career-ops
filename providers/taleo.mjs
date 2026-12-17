// Taleo Enterprise Edition single-company adapter for `tracked_companies:`.
// Users point it at the canonical public section URL
// `https://<tenant>.taleo.net/careersection/<section>/jobsearch.ftl`; the
// provider fetches that shell first, then replays its anonymous
// `POST /careersection/rest/jobboard/searchjobs` request.
// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, fetchTextWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { paginate, reportWalks, scalarId } from './_paginate.mjs';

const TALEO_HOST_RE = /^[a-z0-9-]+\.taleo\.net$/i;
const TALEO_BUSINESS_EDITION_HOST = 'tre.taleo.net';
const SECTION_RE = /^\/careersection\/([a-z0-9._-]+)\/(?:jobsearch|joblist|jobdetail)\.ftl$/i;
// Pagination ends only on proof the board is done (providers/_paginate.mjs):
// an empty page or a page of already-seen requisitions. There is no page cap;
// a default of 100 pages used to cut any board past it without a word.
const DEFAULT_DETAIL_LIMIT = 25;
const MAX_DETAIL_LIMIT = 100;
const INTER_PAGE_DELAY_MS = 200;

function safeEncode(value) {
  try {
    return encodeURIComponent(String(value));
  } catch {
    return encodeURIComponent(String(value).replace(/[\uD800-\uDFFF]/g, '\uFFFD'));
  }
}

function parseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (url.port && url.port !== '443') return null;
    const hostname = url.hostname.replace(/\.$/, '').toLowerCase();
    if (hostname === TALEO_BUSINESS_EDITION_HOST || !TALEO_HOST_RE.test(hostname)) return null;
    url.hostname = hostname;
    const match = url.pathname.match(SECTION_RE);
    if (!match) return null;
    return { url, section: match[1] };
  } catch { return null; }
}

function assertTaleoUrl(raw) {
  const parsed = parseUrl(raw);
  if (!parsed) throw new Error(`taleo: untrusted or invalid TEE URL: ${raw}`);
  return parsed.url;
}

function resolveBoard(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    const parsed = parseUrl(raw);
    if (parsed) return parsed;
  }
  return null;
}

/**
 * Taleo's location column sometimes carries the raw JSON-encoded array the
 * UI groups multi-location postings from (e.g. `["AB-Calgary"]` or
 * `["AB-Calgary","AB-Edmonton"]`) instead of plain text. Detect that shape
 * and join it into readable text; anything else (including a genuinely
 * plain string) passes through unchanged.
 */
function parseLocationField(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed) && parsed.every((v) => typeof v === 'string')) {
          const joined = parsed.map((v) => htmlToText(v)).filter(Boolean).join('; ');
          return joined;
        }
      } catch { /* not valid JSON; fall through to the raw string */ }
    }
  }
  return value;
}

function textValue(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number') return htmlToText(String(value));
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    for (const key of ['value', 'text', 'label', 'name', 'displayValue']) {
      if (value[key] != null) return textValue(value[key]);
    }
  }
  return '';
}

function extractPortal(html) {
  const matches = [
    /[?&]portal=(\d+)/i,
    /["']portal(?:Id)?["']?\s*[:=]\s*["']?(\d+)/i,
    /name=["']portal["'][^>]*value=["'](\d+)/i,
  ];
  for (const re of matches) {
    const hit = html.match(re);
    if (hit) return hit[1];
  }
  return '';
}

function extractLang(url) {
  return url.searchParams.get('lang') || 'en';
}

function extractHeadings(html) {
  const jobsTable = html.match(/<table\b[^>]*id=["']jobs["'][^>]*>[\s\S]*?<thead\b[^>]*>([\s\S]*?)<\/thead>/i);
  const source = jobsTable ? jobsTable[1] : html;
  const labels = [];
  for (const m of source.matchAll(/<(?:th|label)[^>]*>([\s\S]*?)<\/(?:th|label)>/gi)) {
    const value = htmlToText(m[1]);
    if (value && !/^(?:icons?|actions?)$/i.test(value)) labels.push(value);
  }
  return labels;
}

function fieldIndex(headings, patterns) {
  return headings.findIndex((h) => patterns.some((p) => p.test(h)));
}

function parseColumns(row, headings) {
  const columns = Array.isArray(row?.column) ? row.column : [];
  const values = columns.map(textValue);
  const labels = Array.isArray(headings) ? headings : [];
  const positional = labels.length === 0;
  const titleMatch = fieldIndex(labels, [/requisition\s*title/i, /job\s*title/i, /^title$/i]);
  const locationMatch = fieldIndex(labels, [/location/i, /city/i]);
  const postedMatch = fieldIndex(labels, [/posting\s*date/i, /date\s*posted/i, /posted/i]);
  const titleIndex = titleMatch >= 0 ? titleMatch : (positional ? 0 : -1);
  const locationIndex = locationMatch >= 0 ? locationMatch : (positional ? 1 : -1);
  const postedIndex = postedMatch >= 0 ? postedMatch : (positional ? 2 : -1);
  const title = titleIndex >= 0 ? values[titleIndex] : textValue(row?.title || row?.jobTitle);
  const location = parseLocationField(locationIndex >= 0 ? values[locationIndex] : textValue(row?.location || row?.locationsColumns));
  const posted = postedIndex >= 0 ? values[postedIndex] : '';
  return { title, location, posted };
}

function toEpochMs(value) {
  if (!value) return undefined;
  const n = Date.parse(value);
  return Number.isNaN(n) ? undefined : n;
}

/** @param {any} json @param {{url:URL,section:string}} board @param {string[]} headings @param {string} company */
export function parseTaleoResponse(json, board, headings, company) {
  if (json == null || Array.isArray(json)) return [];
  if (typeof json !== 'object') {
    throw new Error(`taleo: unexpected API response — expected an object with requisitionList[], got ${typeof json}`);
  }
  const keys = Object.keys(json);
  if (keys.length === 0) return [];
  const rows = json?.requisitionList;
  if (!Array.isArray(rows)) {
    throw new Error(`taleo: unexpected API response — expected requisitionList[], got keys: [${keys.join(', ')}]`);
  }
  const lang = extractLang(board.url);
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const contestNo = row.contestNo == null ? '' : String(row.contestNo).trim();
    const jobId = row.jobId == null ? '' : String(row.jobId).trim();
    const id = contestNo || jobId;
    if (id == null || String(id).trim() === '') continue;
    const parsed = parseColumns(row, headings);
    if (!parsed.title) continue;
    const detail = new URL(`https://${board.url.hostname}/careersection/${safeEncode(board.section)}/jobdetail.ftl`);
    detail.searchParams.set('job', String(id));
    detail.searchParams.set('lang', lang);
    const job = { title: parsed.title, url: detail.href, company: company || '', location: parsed.location };
    const postedAt = toEpochMs(parsed.posted);
    if (postedAt !== undefined) job.postedAt = postedAt;
    out.push(job);
  }
  return out;
}

function detailLimit(entry) {
  const value = Number(entry.detailLimit);
  return Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_DETAIL_LIMIT)
    : DEFAULT_DETAIL_LIMIT;
}

function decodeDetail(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let decoded = value;
  if (/%[0-9a-f]{2}/i.test(decoded)) {
    try { decoded = decodeURIComponent(decoded); } catch { /* keep the original text */ }
  }
  return htmlToText(decoded);
}

function findJobPosting(node) {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findJobPosting(item);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const type = node['@type'];
  if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) return node;
  if (node['@graph']) return findJobPosting(node['@graph']);
  return null;
}

/** Extract the public JobPosting description embedded in Taleo detail HTML. */
export function parseTaleoDetail(html) {
  if (typeof html !== 'string') return '';
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const posting = findJobPosting(JSON.parse(match[1]));
      const description = decodeDetail(posting?.description);
      if (description) return description;
    } catch { /* another JSON-LD block may still be usable */ }
  }
  return '';
}

function buildSearchUrl(board, portal) {
  const url = new URL(`https://${board.url.hostname}/careersection/rest/jobboard/searchjobs`);
  url.searchParams.set('lang', extractLang(board.url));
  url.searchParams.set('portal', portal);
  return url.href;
}

function buildBody(page) {
  return {
    multilineEnabled: false,
    sortingSelection: { sortBySelectionParam: '5', ascendingSortingOrder: 'true' },
    fieldData: { fields: { KEYWORD: '', LOCATION: '' }, valid: true },
    filterSelectionParam: { searchFilterSelections: [] },
    advancedSearchFiltersSelectionParam: { searchFilterSelections: [] },
    pageNo: page,
  };
}

/** @type {Provider} */
export default {
  id: 'taleo',
  detect(entry) {
    const board = resolveBoard(entry);
    return board ? { url: board.url.href } : null;
  },
  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) throw new Error(`taleo: cannot derive a public Taleo career-section URL for ${entry.name}`);
    const shellUrl = assertTaleoUrl(board.url.href);
    const shell = await fetchTextWithRetry(ctx, shellUrl.href, { redirect: 'error' });
    const portal = extractPortal(shell);
    if (!portal) throw new Error(`taleo: career section is private, unavailable, or missing a public portal id (${shellUrl.href})`);
    const headings = extractHeadings(shell);
    const apiUrl = buildSearchUrl(board, portal);
    /** @param {number} page */
    const fetchPage = async (page) => {
      const json = await fetchJsonWithRetry(ctx, apiUrl, {
        method: 'POST',
        redirect: 'error',
        headers: { 'User-Agent': BROWSER_LIKE_USER_AGENT, Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', tz: 'America/Toronto', tzname: 'America/Toronto' },
        body: JSON.stringify(buildBody(page)),
      });
      const items = parseTaleoResponse(json, board, headings, entry.name);
      // Progress follows the rows the source returned, not the ones
      // parseTaleoResponse kept, so a page of id- or title-less rows is not
      // read as the end (rowId below). A reply without the list is a failed
      // page, never an empty one.
      const raw = Array.isArray(json?.requisitionList) ? json.requisitionList : null;
      const rawTotal = json?.pagingData?.totalCount;
      const total = rawTotal == null || (typeof rawTotal === 'string' && !rawTotal.trim()) ? Number.NaN : Number(rawTotal);
      // A page shorter than pageSize is NOT the end: some Taleo boards return
      // uneven pages (14 rows on page 1, 16 on page 2). The walk ends on an
      // empty page or a page of requisitions already seen.
      return { items, rows: raw, next: page + 1, total: Number.isFinite(total) ? total : null };
    };
    // A row with no id is keyed by a fingerprint of the whole row, which stays
    // the same if the server serves that page again.
    const rowId = (row) => scalarId(typeof row?.contestNo === 'string' ? row.contestNo.trim() : row?.contestNo)
      ?? scalarId(typeof row?.jobId === 'string' ? row.jobId.trim() : row?.jobId);
    const walk = await paginate(ctx, entry, { start: 1, fetchPage, idOf: (job) => job.url, rowId, delayMs: INTER_PAGE_DELAY_MS });
    const all = walk.items;

    // Health probes are deliberately list-only. Normal scans enrich a bounded
    // prefix so a very large board cannot trigger an unbounded request fanout.
    const probing = Number.isInteger(ctx.maxPages) && ctx.maxPages > 0;
    if (entry.fetchDetails === true && !probing) {
      const jobs = all.slice(0, detailLimit(entry));
      for (let i = 0; i < jobs.length; i++) {
        if (i > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
        try {
          const detailHtml = await fetchTextWithRetry(ctx, jobs[i].url, { redirect: 'error' });
          const description = parseTaleoDetail(detailHtml);
          if (description) jobs[i].description = description;
        } catch {
          // Detail enrichment is best-effort. Keep the parsed listing row.
        }
      }
    }
    return reportWalks(all, 'taleo', entry.name, [walk.truncated]);
  },
};

export { extractPortal, extractHeadings, buildBody, buildSearchUrl, resolveBoard };
