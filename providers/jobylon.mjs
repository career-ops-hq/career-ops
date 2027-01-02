// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

// Jobylon provider — a single-company ATS adapter for `tracked_companies:`
// (Jobylon is a Swedish ATS; its customers also publish through "company
// groups" that bundle several employers).
//
// Jobylon's embeddable job widget is a public page,
//   https://cdn.jobylon.com/jobs/companies/<id>/embed/v2/        (one employer)
//   https://cdn.jobylon.com/jobs/company-groups/<id>/embed/v2/   (a group)
// whose inline script assigns every open job to `JBL.embed_v2['jobs']` as a
// JavaScript array literal (id, url, title, company, locations_text,
// departments, employment_type, published_date, is_internal, ...); the widget
// pages through that list in the browser, so one request holds the whole
// board. No login, cookie or token is needed. The postings themselves live at
// `https://emp.jobylon.com/jobs/<id>-<slug>/`, which is the job URL.
//
// Config: the widget link or an `emp.jobylon.com/companies/<id>` /
// `/company-groups/<id>` link in `careers_url` / `api`. The numeric id is
// the only part that is read; the path and port are never inspected. A
// customer's own careers domain is never claimed (its page does not carry the
// id): set `provider: jobylon` and a widget link in `api`.
//
// Failure answers: an unknown id answers 404; a page without the
// `JBL.embed_v2['jobs']` assignment throws, and so does a list that holds
// job objects none of which could be read (markup change). A list that is
// present and empty is an empty board. Postings flagged `is_internal` are
// skipped. `published_date` is a localised text ("2 december 2026"), read for
// English, Swedish, Danish, Norwegian and German month names; other text
// leaves `postedAt` unset.

const CDN_ORIGIN = 'https://cdn.jobylon.com';
const POSTING_ORIGIN = 'https://emp.jobylon.com';
const ID_RE = /^[1-9]\d{0,11}$/;
const PAGE_SIZE = 1000;
const MARKER = "JBL.embed_v2['jobs']";

const MONTHS = {
  january: 1, januari: 1, januar: 1, february: 2, februari: 2, februar: 2, march: 3, mars: 3, marts: 3, märz: 3,
  april: 4, may: 5, maj: 5, mai: 5, june: 6, juni: 6, july: 7, juli: 7, august: 8, augusti: 8,
  september: 9, october: 10, oktober: 10, november: 11, december: 12, desember: 12, dezember: 12,
};

/**
 * `companies/<id>` or `company-groups/<id>` from a widget or emp.jobylon.com link, or null.
 * @param {unknown} raw
 * @returns {string | null}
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
  const m = host === 'cdn.jobylon.com'
    ? u.pathname.match(/^\/jobs\/(companies|company-groups)\/(\d+)\/embed(?:\/|$)/)
    : host === 'emp.jobylon.com'
      ? u.pathname.match(/^\/(companies|company-groups)\/(\d+)(?:\/|$)/)
      : null;
  return m && ID_RE.test(m[2]) ? `${m[1]}/${m[2]}` : null;
}

/** @param {import('./_types.js').PortalEntry} entry */
function boardOf(entry) {
  return boardFromUrl(entry?.api) ?? boardFromUrl(entry?.careers_url);
}

/**
 * Decode the escapes of a single-quoted JavaScript string literal body.
 * @param {string} s
 */
function unescapeJs(s) {
  return s.replace(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g, (_, u, x, c) => {
    if (u || x) return String.fromCharCode(parseInt(u || x, 16));
    return c === 'n' || c === 'r' || c === 't' ? ' ' : c;
  });
}

/**
 * "2 december 2026" → epoch ms (UTC midnight), or undefined.
 * @param {unknown} text
 */
export function parseJobylonDate(text) {
  const m = typeof text === 'string' ? text.trim().toLowerCase().match(/^(\d{1,2})\.? (\p{L}+) (\d{4})$/u) : null;
  const month = m ? MONTHS[/** @type {keyof typeof MONTHS} */ (m[2])] : undefined;
  if (!m || !month) return undefined;
  const ms = Date.UTC(Number(m[3]), month - 1, Number(m[1]));
  const d = new Date(ms);
  return Number.isNaN(ms) || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== Number(m[1]) ? undefined : ms;
}

/**
 * Read the job list out of an embed page. Throws when the page has no job-list
 * assignment, or the list holds job objects but none could be read.
 * @param {string} html
 * @param {string} board  `companies/<id>` or `company-groups/<id>`, for the identity
 * @returns {{ jobs: import('./_types.js').Job[], rawCount: number }}
 */
export function parseJobylonEmbed(html, board) {
  const start = typeof html === 'string' ? html.indexOf(MARKER) : -1;
  if (start < 0) throw new Error(`jobylon: no job list (${MARKER}) in the widget page for ${board}`);
  // The container must really be an array assignment (`= [`): `= null` or any other value is a changed payload, not an empty board.
  if (!/^\s*=\s*\[/.test(html.slice(start + MARKER.length, start + MARKER.length + 64))) {
    throw new Error(`jobylon: ${MARKER} in the widget page for ${board} is not an array assignment (payload changed?)`);
  }
  const end = html.slice(start).search(/\n\s*\];/);
  // ...and it must be closed: an unterminated array is a truncated or changed page, not an empty board.
  if (end < 0 && !/^\s*=\s*\[\s*\]/.test(html.slice(start + MARKER.length, start + MARKER.length + 64))) {
    throw new Error(`jobylon: ${MARKER} in the widget page for ${board} is never closed (page truncated or payload changed?)`);
  }
  const block = end < 0 ? html.slice(start) : html.slice(start, start + end);
  const starts = [...block.matchAll(/\bid:\s*'([^'\\\n]*)',\s*\n\s*url:/g)];
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  let readable = 0; // records with a title and a posting path, internal ones included
  starts.forEach((m, i) => {
    const part = block.slice(m.index, i + 1 < starts.length ? starts[i + 1].index : undefined);
    const str = (/** @type {string} */ key) => {
      const v = part.match(new RegExp(`(?:^|\\n)\\s*${key}:\\s*'((?:[^'\\\\\\n]|\\\\.)*)'`));
      return v ? decodeEntities(unescapeJs(v[1])).trim() : '';
    };
    const title = str('title');
    const path = str('url');
    if (!title || !/^\/jobs\/[\w.~%-]+\/?$/.test(path)) return;
    readable++;
    if (/\bis_internal:\s*true\b/.test(part)) return;
    const url = `${POSTING_ORIGIN}${path}`;
    if (seen.has(url)) return;
    seen.add(url);
    /** @type {import('./_types.js').Job} */
    const job = { title, url, company: str('company'), location: str('locations_text') };
    const postedAt = parseJobylonDate(str('published_date'));
    if (postedAt !== undefined) job.postedAt = postedAt;
    Object.assign(job, employmentTypeField(str('employment_type')));
    const deps = (part.match(/departments:\s*\[([^\]]*)\]/) ?? [])[1] ?? '';
    const department = [...deps.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((d) => decodeEntities(unescapeJs(d[1])).trim()).filter(Boolean).join(' | ');
    if (department) job.department = department;
    const id = m[1];
    if (/^[1-9]\d{0,15}$/.test(id)) job.listingIdentity = { ats_provider: 'jobylon', board_slug: board, posting_id: id };
    jobs.push(job);
  });
  // An internal-only board is a board with no public postings, not a parser failure.
  if (!jobs.length && !readable && /\btitle:\s*'/.test(block)) {
    throw new Error(`jobylon: the widget page for ${board} holds job objects but none could be read (markup changed?)`);
  }
  return { jobs, rawCount: starts.length };
}

/** @type {Provider} */
export default {
  id: 'jobylon',

  detect(entry) {
    const board = boardOf(entry);
    return board ? { url: `${CDN_ORIGIN}/jobs/${board}/embed/v2/` } : null;
  },

  async fetch(entry, ctx) {
    const board = boardOf(entry);
    if (!board) {
      throw new Error(`jobylon: no Jobylon widget or emp.jobylon.com/companies/<id> link in careers_url/api for ${entry?.name}`);
    }
    const url = `${CDN_ORIGIN}/jobs/${board}/embed/v2/?target=jobylon-jobs-widget&page_size=${PAGE_SIZE}`;
    const html = await fetchTextWithRetry(ctx, url, { redirect: 'error', headers: { accept: 'text/html' } });
    const { jobs, rawCount } = parseJobylonEmbed(html, board);
    for (const job of jobs) job.company ||= entry.name;
    if (rawCount >= PAGE_SIZE) {
      console.warn(`jobylon: ${entry.name} lists ${rawCount} postings, the widget's page size; the board may be longer`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
