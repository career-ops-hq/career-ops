// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// CareerPlug provider (`<board>.careerplug.com`).
// Target list: `tracked_companies:` — one entry per employer board. A
// single-company ATS adapter reading the public, server-rendered job list:
//
//   GET https://<board>.careerplug.com/jobs[?page=N]
//   → one `<a aria-label="<title> in <place>" href="/jobs/<id>">` card per
//     posting, holding the title (`span.name`), location and full/part time.
//
// robots.txt on a board host disallows /apps/, /j/, /auth_results/,
// /attachments/, /manage/, /admin/, /jobs.js and /account.js; `/jobs` and
// `/jobs/<id>` are not listed. The page size is not stated anywhere, so the
// walk ends on its own: an empty page, or a page with no posting not already
// seen. No detail pages are fetched.

import { decodeEntities } from './_html-entities.mjs';
import { HTML_TAG_RE } from './_html-to-text.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const HOST_RE = /^[a-z0-9][a-z0-9-]*\.careerplug\.com$/;
const NON_BOARD_LABELS = new Set(['www', 'app', 'api', 'static', 'cdn', 'help', 'support', 'assets']);
const INTER_PAGE_DELAY_MS = 500;
const DEFAULT_MAX_PAGES = 50;
const MAX_PAGES_CAP = 200;

/** @param {any} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * @param {any} entry
 * @returns {string | null}
 */
function resolveHost(entry) {
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try { parsed = new URL(raw.trim()); } catch { continue; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
    if (!HOST_RE.test(host) || NON_BOARD_LABELS.has(host.split('.')[0])) continue;
    return host;
  }
  return null;
}

/** @param {string} html */
const cellText = (html) => decodeEntities(html.replace(HTML_TAG_RE, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parse one `/jobs` page. Exported for unit tests.
 * `/jobs/<digits>` links present but no card parsed throws (markup change);
 * neither present on a CareerPlug page is an empty page.
 * @param {string} html
 * @param {string} host
 * @param {string} companyName
 * @returns {{ jobs: any[], rawLinks: number }}
 */
export function parseJobsPage(html, host, companyName) {
  if (typeof html !== 'string' || !/id=["']cp-html["']|careerplug\.com/i.test(html)) {
    throw new Error(`careerplug: ${companyName} did not return CareerPlug markup`);
  }
  const anchors = [...html.matchAll(/<a\b([^>]*\bhref=["']\/jobs\/(\d+)["'][^>]*)>([\s\S]*?)<\/a>/gi)];
  const jobs = [];
  const seen = new Set();
  for (const [, , id, inner] of anchors) {
    if (seen.has(id)) continue;
    const title = cellText(inner.match(/<span\b[^>]*\bclass=["']name["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? '');
    if (!title) continue;
    seen.add(id);
    const location = cellText(inner.match(/<div\b[^>]*\bclass=["']job-location\b[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)?.[1] ?? '')
      .replace(/^Location:\s*/i, '');
    jobs.push({ title, url: `https://${host}/jobs/${id}`, company: companyName, location });
  }
  if (anchors.length > 0 && jobs.length === 0) {
    throw new Error(`careerplug: ${companyName} listed ${anchors.length} posting links but no card could be read — markup changed?`);
  }
  return { jobs, rawLinks: anchors.length };
}

/** @type {Provider} */
export default {
  id: 'careerplug',

  detect(entry) {
    const host = resolveHost(entry);
    return host ? { url: `https://${host}/jobs` } : null;
  },

  async fetch(entry, ctx) {
    const host = resolveHost(entry);
    if (!host) throw new Error(`careerplug: cannot derive a <board>.careerplug.com host for ${entry?.name}`);
    const name = String(entry?.name || '');
    const ctxMax = Number(ctx?.maxPages);
    const maxPages = Math.min(resolveMaxPages(entry), ctxMax > 0 ? ctxMax : Infinity);
    const jobs = [];
    const seen = new Set();
    let stop = 'complete';
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = `https://${host}/jobs${page > 1 ? `?page=${page}` : ''}`;
      let html;
      try {
        html = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      } catch (err) {
        if (page === 1 || Number.isInteger(ctx?.maxPages)) throw err;
        console.error(`⚠️  careerplug: ${name} page ${page} failed (${err?.message}); keeping ${jobs.length} postings`);
        stop = 'fetch-error';
        break;
      }
      const parsed = parseJobsPage(html, host, name);
      let added = 0;
      for (const j of parsed.jobs) {
        if (seen.has(j.url)) continue;
        seen.add(j.url);
        jobs.push(j);
        added += 1;
      }
      if (parsed.rawLinks === 0 || added === 0) { stop = 'complete'; break; }
      if (page === maxPages) stop = 'cap';
    }
    if (stop === 'cap' && !Number.isInteger(ctx?.maxPages)) {
      console.error(`⚠️  careerplug: ${name} hit the ${maxPages}-page cap with ${jobs.length} postings; raise max_pages on this entry`);
    }
    if (stop === 'cap' || stop === 'fetch-error') {
      markTruncated(jobs, stop === 'cap' ? 'page-cap' : 'fetch-error', { fetched: jobs.length });
    }
    return jobs;
  },
};
