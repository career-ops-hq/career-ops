// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { decodeEntities } from './_html-entities.mjs';

// ETH Zurich provider — the university's own job portal at jobs.ethz.ch.
// Targets `tracked_companies:` — one entry, one employer.
//
// ETH does not run a commercial ATS on this board: it is a server-rendered
// list, so one GET returns the whole inventory with no pagination and no
// JSON API to hit (136 postings in 173 KB, measured 2026-12-13).
//
//   GET https://jobs.ethz.ch/?language=en
//
// Each posting is a <li class="job-ad__item__wrapper"> inside a
// <div data-key="{id}"> wrapper carrying:
//   - <a href="/job/view/{slug}">            the permalink
//   - <h3 class="job-ad__item__title">       the title
//   - <div class="job-ad__item__details">    "100%, Zurich, fixed-term"
//   - <div class="job-ad__item__company">    "11.12.2026 | Department of ..."
//
// `data-key` is the board's own numeric posting id and is used for
// listingIdentity; the permalink slug is NOT (it is two shapes in the same
// page — `JOPG_ethz_<random>` for most rows, a bare number for a few).
//
// The details cell is a comma-joined triple of workload, place and contract
// type. Only the place is read out of it: workload and contract type are
// presentational text here, not dedicated fields, so deriving
// `employmentType` from them would be inference, which the provider contract
// forbids. Dates are dd.mm.yyyy, parsed to epoch ms at UTC midnight.
//
// The `?language=` parameter swaps the UI and some titles between `en` and
// `de` but returns the same postings at the same URLs, so the provider asks
// for one language only and never returns language variants.

const HOST = 'jobs.ethz.ch';
const BOARD_URL = `https://${HOST}/?language=en`;
const DATE_RE = /(\d{1,2})\.(\d{1,2})\.(\d{4})/;
const MAX_BYTES = 4_000_000;

/** @param {unknown} raw @returns {boolean} */
function isEthzUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'https:' && url.hostname.toLowerCase() === HOST;
  } catch {
    return false;
  }
}

/** @param {any} entry @returns {boolean} */
export function isEthzBoard(entry) {
  // Each candidate is validated on its own: a non-ETHZ `api` value must not
  // hide a valid jobs.ethz.ch careers_url on the same entry.
  return isEthzUrl(entry?.api) || isEthzUrl(entry?.careers_url);
}

/** @param {string} value @returns {string} */
function text(value) {
  // `(>?)` + replacer, not `<[^>]*>`: an unclosed "<" must not make the
  // strip quadratic (tests/providers/linear-tag-strip.test.mjs).
  return decodeEntities(String(value).replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** @param {string} value @returns {number | undefined} */
export function parsePostedAt(value) {
  const m = DATE_RE.exec(String(value));
  if (!m) return undefined;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  if (back.getUTCDate() !== day || back.getUTCMonth() !== month - 1) return undefined;
  return ms;
}

/**
 * Read the place out of the details cell ("100%, Zurich, fixed-term").
 * The workload segment ends in %, the contract segment is a known word; what
 * is left is the place. Returns '' rather than guessing.
 *
 * @param {string} details
 * @returns {string}
 */
export function parseLocation(details) {
  const parts = String(details)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const CONTRACT = /^(fixed-term|permanent|befristet|unbefristet|Lehrstelle|apprenticeship|internship)$/i;
  const WORKLOAD = /^\d{1,3}\s*%(\s*-\s*\d{1,3}\s*%)?$/;
  const places = parts.filter((p) => !WORKLOAD.test(p) && !CONTRACT.test(p));
  return places.join(', ');
}

/**
 * @param {string} html
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseJobs(html, company) {
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  const body = String(html);

  // Split on the per-posting wrapper so a malformed card cannot swallow the
  // next one; the data-key lives on the wrapper that opens each block.
  const blocks = body.split(/<div\s+data-key="/i).slice(1);
  for (const block of blocks) {
    const idMatch = /^([^"]{1,64})"/.exec(block);
    const postingId = idMatch ? idMatch[1].trim() : '';

    const anchor = /<a\b[^>]*href="(\/job\/view\/[^"]+)"/i.exec(block);
    if (!anchor) continue;

    let url;
    try {
      url = new URL(decodeEntities(anchor[1]), `https://${HOST}/`);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== HOST) continue;
    if (seen.has(url.href)) continue;

    const titleMatch = /<h3\b[^>]*class="[^"]*job-ad__item__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i.exec(block);
    const title = titleMatch ? text(titleMatch[1]) : '';
    if (!title) continue;
    seen.add(url.href);

    const detailsMatch = /<div\b[^>]*class="[^"]*job-ad__item__details[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const metaMatch = /<div\b[^>]*class="[^"]*job-ad__item__company[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: url.href,
      company,
      location: detailsMatch ? parseLocation(text(detailsMatch[1])) : '',
    };
    const postedAt = metaMatch ? parsePostedAt(text(metaMatch[1])) : undefined;
    if (postedAt !== undefined) job.postedAt = postedAt;
    if (/^[A-Za-z0-9_-]+$/.test(postingId)) {
      job.listingIdentity = { ats_provider: 'ethz', board_slug: HOST, posting_id: postingId };
    }
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'ethz',

  detect(entry) {
    return isEthzBoard(entry) ? { url: BOARD_URL } : null;
  },

  async fetch(entry, ctx) {
    if (!isEthzBoard(entry) && entry?.provider !== 'ethz') {
      throw new Error(`ethz: ${entry?.name ?? 'entry'} is not an ETH Zurich job board url`);
    }
    const html = await ctx.fetchText(BOARD_URL, {
      redirect: 'error',
      maxBytes: MAX_BYTES,
      headers: { accept: 'text/html' },
    });
    const company = typeof entry?.name === 'string' && entry.name ? entry.name : 'ETH Zurich';
    return parseJobs(html, company);
  },
};
