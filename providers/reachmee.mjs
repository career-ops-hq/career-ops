// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

// ReachMee provider (Talentech group; common with Nordic employers) — a
// single-company ATS adapter for `tracked_companies:`.
//
// A customer's career page embeds its job list from
//   https://webNNN.reachmee.com/ext/I<installation>/<customer>/main?site=<n>&validator=<v>&lang=<xx>
// `validator` is a public embed parameter (the same for every visitor; without
// it the page answers 404), so the link the employer's careers page carries is
// the whole configuration. The list page is server-rendered: a table
// (`id='jobsTable'`) with one row per open job, whose header ids name the
// columns (col-1 job, col-5 published, col-6 published to, others place) and
// whose title cell links `/ext/I../<customer>/job?...&job_id=<n>`. One request
// holds the whole board; there is no pagination and no per-posting request.
//
// Config: put that link (also a `/job?...&job_id=` link from the same board)
// in `careers_url` / `api`. detect() claims only the vendor's own hosts
// (`webNNN.reachmee.com`); the employer's branded careers domain can never be
// claimed, so it is wired explicitly: `provider: reachmee` plus the embed link
// in `api`. The URL is rebuilt from its validated parts, never forwarded as given.
//
// Failure answers: a page without the job table and without job links is an
// empty board only when it still carries ReachMee's job-table script
// (`jobsTable`, which an empty board keeps); any other page throws.
// Job links present but no row read (a markup change) throws.

const HOST_RE = /^web\d{1,4}\.reachmee\.com$/;
const INSTALLATION_RE = /^I\d{1,4}$/;
const CUSTOMER_RE = /^\d{1,9}$/;
const SITE_RE = /^\d{1,5}$/;
const VALIDATOR_RE = /^[0-9a-fA-F]{8,64}$/;
const LANG_RE = /^[A-Za-z]{2}$/;

/**
 * The board a ReachMee link names, rebuilt from validated parts, or null.
 * @param {unknown} raw
 * @returns {{ host: string, installation: string, customer: string, site: string, validator: string, lang: string } | null}
 */
export function boardFromUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  if (!HOST_RE.test(host)) return null;
  const m = u.pathname.match(/^\/ext\/([^/]+)\/([^/]+)\/(?:main|job)\/?$/);
  if (!m || !INSTALLATION_RE.test(m[1]) || !CUSTOMER_RE.test(m[2])) return null;
  const site = u.searchParams.get('site') ?? '';
  const validator = u.searchParams.get('validator') ?? '';
  const lang = u.searchParams.get('lang') ?? 'UK';
  if (!SITE_RE.test(site) || !VALIDATOR_RE.test(validator) || !LANG_RE.test(lang)) return null;
  return { host, installation: m[1], customer: m[2], site, validator, lang };
}

/** @param {import('./_types.js').PortalEntry} entry */
function boardOf(entry) {
  return boardFromUrl(entry?.api) ?? boardFromUrl(entry?.careers_url);
}

/** @param {NonNullable<ReturnType<typeof boardFromUrl>>} b */
function listUrl(b) {
  return `https://${b.host}/ext/${b.installation}/${b.customer}/main?site=${b.site}&validator=${b.validator}&lang=${b.lang}`;
}

/** @param {string} html */
function text(html) {
  return decodeEntities(html.replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/**
 * "2026-12-08" (from the cell's hidden sort value) → epoch ms, or undefined.
 * @param {string} cell
 */
function dateOf(cell) {
  const m = cell.match(/>\s*(\d{4})-(\d{2})-(\d{2})\s*</);
  if (!m) return undefined;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  return Number.isNaN(ms) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3]) ? undefined : ms;
}

/**
 * Read the list page. Throws unless it is a ReachMee job-list page, or when
 * job links are present but no row could be read.
 * @param {string} html
 * @param {NonNullable<ReturnType<typeof boardFromUrl>>} board
 * @param {string} companyName
 * @returns {import('./_types.js').Job[]}
 */
export function parseReachmeeList(html, board, companyName) {
  if (typeof html !== 'string') throw new Error(`reachmee: unexpected response for ${board.customer} — expected an HTML page, got: [${typeof html}]`);
  const table = html.match(/<table[^>]*\bid=['"]jobsTable['"][\s\S]*?<\/table>/i)?.[0] ?? '';
  const linkSignal = /\bjob_id=\d+/.test(html);
  if (!table) {
    if (linkSignal) throw new Error(`reachmee: job links but no job table on the page for ${board.customer} (markup changed?)`);
    if (/jobsTable/.test(html)) return [];
    throw new Error(`reachmee: the page for ${board.customer} is not a ReachMee job list`);
  }
  const heads = [...(table.match(/<thead[\s\S]*?<\/thead>/i)?.[0] ?? '').matchAll(/<th([^>]*)>([\s\S]*?)<\/th>/gi)]
    .map((m) => ({ id: m[1].match(/id=['"]([^'"]+)/)?.[1] ?? '', label: text(m[2]) }));
  const at = (/** @type {string} */ id) => heads.findIndex((h) => h.id === id);
  const iTitle = Math.max(0, at('col-1'));
  const iPublished = at('col-5');
  const iPlace = at('col-9');
  // A table without an explicit <tbody> keeps its rows directly under <table>: read those, so
  // posting links in it are never mistaken for an empty board. Header rows hold no <td>.
  const body = table.match(/<tbody[\s\S]*?<\/tbody>/i)?.[0] ?? table;
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  for (const row of body.split(/<tr[^>]*>/i).slice(1)) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    const a = (cells[iTitle] ?? '').match(/<a[^>]+href=['"]([^'"]*\bjob_id=(\d+)[^'"]*)['"][^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    const title = text(a[3]);
    const link = boardFromUrl(decodeEntities(a[1]));
    if (!title || !link || link.host !== board.host || link.customer !== board.customer || link.installation !== board.installation) continue;
    const url = `https://${link.host}/ext/${link.installation}/${link.customer}/job?site=${link.site}&lang=${link.lang}&validator=${link.validator}&job_id=${a[2]}`;
    if (seen.has(url)) continue;
    seen.add(url);
    /** @type {import('./_types.js').Job} */
    const job = { title, url, company: companyName, location: iPlace >= 0 ? text(cells[iPlace] ?? '') : '' };
    // One template shows the date only as the title attribute of the job link.
    const titleDate = a[0].match(/ title=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];
    const postedAt = iPublished >= 0 ? dateOf(cells[iPublished] ?? '') : titleDate ? dateOf(`>${titleDate}<`) : undefined;
    if (postedAt !== undefined) job.postedAt = postedAt;
    job.listingIdentity = { ats_provider: 'reachmee', board_slug: `${board.installation}/${board.customer}/${board.site}`, posting_id: a[2] };
    jobs.push(job);
  }
  if (!jobs.length && body.includes('job_id=')) {
    throw new Error(`reachmee: the job table for ${board.customer} has job links but no row could be read (markup changed?)`);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'reachmee',

  detect(entry) {
    const board = boardOf(entry);
    return board ? { url: listUrl(board) } : null;
  },

  async fetch(entry, ctx) {
    const board = boardOf(entry);
    if (!board) {
      throw new Error(`reachmee: no webNNN.reachmee.com/ext/I<n>/<customer>/main?site=..&validator=.. link in careers_url/api for ${entry?.name}`);
    }
    const html = await fetchTextWithRetry(ctx, listUrl(board), { redirect: 'error' });
    return parseReachmeeList(html, board, entry.name);
  },
};
