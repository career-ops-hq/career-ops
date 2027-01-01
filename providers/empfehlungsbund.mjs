// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { decodeEntities } from './_html-entities.mjs';
import { visibleText } from './_html-to-text.mjs';
import { currentAbortSignal } from './_connection-scope.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

// Empfehlungsbund provider — public, server-rendered search pages at
// https://en.empfehlungsbund.de/jobs/search. The site has no documented
// anonymous listing API; job cards are present in the initial HTML, so this
// parser keeps scans token-free and avoids a browser dependency. The German
// host rate-limits Node's TLS client (429) while the official EN locale serves
// the same public listings to it, so every accepted portal URL is canonicalized
// to that source host.

const SOURCE_HOST = 'en.empfehlungsbund.de';
const TRUSTED_HOSTS = new Set(['www.empfehlungsbund.de', SOURCE_HOST]);
const SEARCH_PATH = '/jobs/search';
const DEFAULT_SEARCH_URL = `https://${SOURCE_HOST}${SEARCH_PATH}`;
const DEFAULT_MAX_PAGES = 100;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 150;
const DETAIL_PACE_MS = 150;

export const clean = visibleText;

/** @param {string} tag @param {string} name */
function attribute(tag, name) {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)')`, 'i'));
  return match ? (match[1] ?? match[2] ?? '') : '';
}

/** @param {string} raw @returns {string | null} */
function canonicalSearchUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !TRUSTED_HOSTS.has(url.hostname.toLowerCase())) return null;
    const source = new URL(DEFAULT_SEARCH_URL);
    source.search = url.search;
    return source.href;
  } catch {
    return null;
  }
}

/** Resolve an entry URL to the trusted public search endpoint. */
export function resolveSearchUrl(entry) {
  // Each candidate is validated on its own: a non-Empfehlungsbund `api` value
  // must not hide a valid careers_url on the same entry.
  const offered = [entry?.api, entry?.careers_url].filter((v) => v !== undefined && v !== null && v !== '');
  if (offered.length === 0) return canonicalSearchUrl(DEFAULT_SEARCH_URL);
  for (const raw of offered) {
    if (typeof raw !== 'string') continue;
    const resolved = canonicalSearchUrl(raw);
    if (resolved) return resolved;
  }
  return null;
}

const JOB_ELEMENT_OPEN_RE = /<div\b(?=[^>]*\sclass=(?:"[^"]*\bjob-element\b[^"]*"|'[^']*\bjob-element\b[^']*'))[^>]*>/gi;
const DIV_TAG_RE = /<(\/?)div\b[^>]*>/gi;
const SEARCH_SHELL_RE = /\sid=(?:"(?:search_btn|domain_job_tiles|search_radius)"|'(?:search_btn|domain_job_tiles|search_radius)')/i;
const POSTING_LINK_RE = /\shref=["']?(?:https:\/\/(?:www|en)\.empfehlungsbund\.de)?\/jobs\/\d+/i;

/**
 * Extract the inner HTML of each balanced `<div class="...job-element...">...</div>`
 * card. Unclosed cards are skipped instead of slicing to EOF.
 *
 * @param {string} html
 * @returns {string[]}
 */
function extractCardFragments(html) {
  const fragments = [];
  JOB_ELEMENT_OPEN_RE.lastIndex = 0;
  let openMatch;
  while ((openMatch = JOB_ELEMENT_OPEN_RE.exec(html)) !== null) {
    const start = openMatch.index + openMatch[0].length;
    DIV_TAG_RE.lastIndex = start;
    let depth = 1;
    let tagMatch;
    while ((tagMatch = DIV_TAG_RE.exec(html)) !== null) {
      depth += tagMatch[1] === '/' ? -1 : 1;
      if (depth === 0) {
        fragments.push(html.slice(start, tagMatch.index));
        break;
      }
    }
  }
  return fragments;
}

/** @param {string} html */
function isRecognizedSearchPage(html) {
  return typeof html === 'string' && SEARCH_SHELL_RE.test(html);
}

/**
 * Parse one public search page into raw job rows. Every card is parsed in
 * isolation so an employer or location cannot be paired with the next card.
 *
 * @param {string} html
 * @param {string} origin
 * @returns {{ id: string, title: string, url: string, company: string, location: string }[]}
 */
export function parseJobCards(html, origin) {
  if (typeof html !== 'string') return [];
  const cards = extractCardFragments(html);
  const out = [];
  const seen = new Set();

  for (const card of cards) {
    const link = /<a\b[^>]*\sclass=(?:"[^"]*\bstretched-link\b[^"]*"|'[^']*\bstretched-link\b[^']*')[^>]*>([\s\S]*?)<\/a>/i.exec(card);
    if (!link || link.index == null) continue;
    const tag = link[0].slice(0, link[0].indexOf('>') + 1);
    const href = attribute(tag, 'href');
    const title = clean(link[1]);
    if (!href || !title) continue;

    let url;
    try {
      url = new URL(href, origin);
    } catch {
      continue;
    }
    const idMatch = url.pathname.match(/^\/jobs\/(\d+)(?:\/|$)/);
    if (url.protocol !== 'https:' || !TRUSTED_HOSTS.has(url.hostname.toLowerCase()) || !idMatch || seen.has(idMatch[1])) continue;

    const companyAnchor = [...card.matchAll(/<a\b[^>]*>/gi)].find((match) => attribute(match[0], 'href').includes('/partner_profil/'));
    const company = companyAnchor ? clean(attribute(companyAnchor[0], 'title')) : '';
    if (!company) continue;
    const afterTitle = card.slice(link.index + link[0].length);
    const locationMatch = /<div\b[^>]*\sclass=(?:"[^"]*\btext-muted\b[^"]*\bsmall\b[^"]*"|'[^']*\btext-muted\b[^']*\bsmall\b[^']*')[^>]*>([\s\S]*?)<\/div>/i.exec(afterTitle);
    const location = locationMatch ? clean(locationMatch[1]) : '';

    seen.add(idMatch[1]);
    out.push({ id: idMatch[1], title, url: `${url.origin}${url.pathname}`, company, location });
  }
  return out;
}

/**
 * Extract and validate the employer's own posting URL from the `#apply_form`
 * `<apply-card data-job="...">` payload on an Empfehlungsbund job page.
 *
 * @param {string} html
 * @returns {string | null}
 */
export function parseApplyCardLink(html) {
  if (typeof html !== 'string') return null;
  const applyFormMatch = /<[a-z]+\b[^>]*\bid=(?:"apply_form"|'apply_form')[^>]*>([\s\S]*)/i.exec(html);
  if (!applyFormMatch) return null;
  const cardMatch = /<apply-card\b[^>]*>/i.exec(applyFormMatch[1]);
  if (!cardMatch) return null;
  const raw = attribute(cardMatch[0], 'data-job');
  if (!raw) return null;

  let parsed;
  try {
    parsed = JSON.parse(decodeEntities(raw));
  } catch {
    return null;
  }
  const link = typeof parsed?.link === 'string' ? parsed.link.trim() : '';
  if (!link) return null;
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * @param {{ title: string, url: string, company: string, location: string }[]} jobs
 * @param {any} ctx
 */
async function resolveEmployerUrls(jobs, ctx) {
  // Detail fetches are sequential and paced (up to ~10 per page).
  for (let i = 0; i < jobs.length; i++) {
    if (i > 0) await sleep(DETAIL_PACE_MS, ctx);
    try {
      const html = await fetchTextWithRetry(ctx, jobs[i].url, {
        headers: { accept: 'text/html' },
        redirect: 'error',
      });
      const employerUrl = parseApplyCardLink(html);
      if (employerUrl) jobs[i].url = employerUrl;
    } catch (err) {
      if (currentAbortSignal()?.aborted || ctx?.signal?.aborted || (err?.name === 'AbortError' && err?.timedOut !== true)) {
        throw err;
      }
    }
  }
}

/** @param {object} entry */
function resolveMaxPages(entry) {
  const value = entry?.max_pages;
  if (Number.isInteger(value) && value > 0) return Math.min(value, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** @type {Provider} */
export default {
  id: 'empfehlungsbund',

  detect(entry) {
    for (const raw of [entry?.api, entry?.careers_url]) {
      if (typeof raw === 'string' && canonicalSearchUrl(raw)) return { url: raw };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const resolved = resolveSearchUrl(entry);
    if (!resolved) throw new Error(`empfehlungsbund: cannot resolve public search URL for ${entry.name}`);
    const maxPages = resolveMaxPages(entry);
    const ctxCap = Number(ctx?.maxPages) > 0 ? Number(ctx.maxPages) : Infinity;
    const pagesToFetch = Math.min(maxPages, ctxCap);
    const seen = new Set();
    const jobs = [];
    let hitCeiling = true;

    for (let page = 1; page <= pagesToFetch; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = new URL(resolved);
      url.searchParams.set('page', String(page));
      const html = await fetchTextWithRetry(ctx, url.href, {
        headers: { accept: 'text/html' },
        redirect: 'error',
      });
      const rows = parseJobCards(html, url.origin);
      if (rows.length === 0) {
        const isBlank = typeof html !== 'string' || !html.trim();
        if (!isBlank) {
          if (!isRecognizedSearchPage(html)) {
            throw new Error(`empfehlungsbund: unrecognized search page response on page ${page} for ${entry.name}`);
          }
          if (POSTING_LINK_RE.test(html)) {
            throw new Error(`empfehlungsbund: page ${page} for ${entry.name} has posting links but 0 parsed cards — markup may have changed`);
          }
        }
        hitCeiling = false;
        break;
      }

      let fresh = 0;
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        fresh++;
        jobs.push({
          title: row.title,
          url: row.url,
          company: row.company,
          location: row.location,
        });
      }
      if (fresh === 0) {
        hitCeiling = false;
        break;
      }
    }

    if (!Number.isFinite(ctxCap)) {
      await resolveEmployerUrls(jobs, ctx);
    }

    if (hitCeiling && !(ctxCap <= maxPages)) {
      const advice = maxPages >= MAX_PAGES_CAP
        ? 'hard page limit reached'
        : 'raise max_pages on this entry for more';
      console.error(`⚠️  empfehlungsbund: ${entry.name} truncated at max_pages=${maxPages} (${jobs.length} jobs) — ${advice}`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
