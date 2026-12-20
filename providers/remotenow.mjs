// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { markTruncated } from '../lib/board-truncation.mjs';
import { normalizeEmploymentType } from './_employment-type.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { workplaceField } from './_workplace-type.mjs';

const SITE_ORIGIN = 'https://www.remotenow.tech';
const TRUSTED_HOST = 'remotenow.tech';
const API_BASE = `${SITE_ORIGIN}/api/jobs`;
const DEFAULT_MAX_PAGES = 50;
const MAX_PAGES_CAP = 200;
const PAGE_DELAY_MS = 180;

/**
 * Enforce HTTPS and host pinned to remotenow.tech to prevent SSRF.
 * @param {string} url
 * @returns {URL}
 */
function assertRemotenowUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`remotenow: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`remotenow: URL must use HTTPS: ${url}`);
  }
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host !== TRUSTED_HOST) {
    throw new Error(`remotenow: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return parsed;
}

/**
 * Resolve page cap from ctx.maxPages or entry.max_pages.
 * @param {any} entry
 * @param {any} ctx
 * @returns {number}
 */
function resolveMaxPages(entry, ctx) {
  const raw = ctx?.maxPages ?? entry?.max_pages;
  if (Number.isInteger(raw) && raw > 0) return Math.min(raw, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * Map one remotenow.tech API record to a normalized Job.
 * Exported for unit tests.
 * @param {any} item
 * @returns {Job | null}
 */
export function normalizeRemotenowJob(item) {
  if (!item || item.id == null || item.isDemo) return null;
  if (item.status && item.status !== 'ACTIVE') return null;
  if (item.freeApply === false || item.canApply === false) return null;

  const title = String(item.title || item.titleZh || '').trim();
  const company = String(item.companyName || '').trim();
  if (!title || !company) return null;

  const url = `${SITE_ORIGIN}/jobs/${item.id}`;
  const location = String(item.location || '').trim();

  /** @type {number | undefined} */
  let postedAt;
  if (item.publishedAt != null) {
    const ts = Date.parse(String(item.publishedAt));
    if (!Number.isNaN(ts)) postedAt = ts;
  }

  // Only read full-description fields; never fall back to short `summary` teasers
  const rawDesc = item.descriptionOriginal || item.descriptionZh || '';
  const description = htmlToText(String(rawDesc), { cap: Infinity }).trim();

  const eligibilityParts = [];
  if (item.eligibility) eligibilityParts.push(String(item.eligibility).trim());
  if (item.timezoneNote) eligibilityParts.push(String(item.timezoneNote).trim());
  const eligibilityText = eligibilityParts.filter(Boolean).join(' | ');
  const employmentType = normalizeEmploymentType(item.employmentType);

  /** @type {Job} */
  const job = {
    title,
    url,
    company,
    location,
    ...(postedAt !== undefined ? { postedAt } : {}),
    ...(description ? { description } : {}),
    ...(eligibilityText ? { eligibilityText } : {}),
    ...(employmentType ? { employmentType } : {}),
    ...workplaceField(item.workplaceType ?? item.workMode),
  };
  return job;
}

/** @type {Provider} */
export default {
  id: 'remotenow',

  detect(entry) {
    if (entry?.provider === 'remotenow') {
      return { url: entry.careers_url || entry.api || `${SITE_ORIGIN}/jobs` };
    }
    const raw = String(entry?.careers_url || entry?.api || '');
    if (/^https:\/\/(?:www\.)?remotenow\.tech(?:\/|$)/i.test(raw)) {
      return { url: raw };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const configuredUrl = entry?.careers_url || entry?.api;
    if (configuredUrl) assertRemotenowUrl(configuredUrl);
    const maxPages = resolveMaxPages(entry, ctx);
    const maxAgeDays = Number.isInteger(entry?.max_age_days) && entry.max_age_days > 0
      ? entry.max_age_days
      : 90;
    const cutoffTs = Date.now() - maxAgeDays * 86_400_000;

    const seen = new Set();
    /** @type {Job[]} */
    const jobs = [];
    let stopReason = '';

    for (let page = 1; page <= maxPages; page++) {
      const apiUrl = new URL(API_BASE);
      apiUrl.searchParams.set('sort', 'newest');
      apiUrl.searchParams.set('page', String(page));
      apiUrl.searchParams.set('free', 'true');

      const payload = await fetchJsonWithRetry(ctx, apiUrl.toString(), { redirect: 'error' });
      const items = payload?.data?.items;
      if (!Array.isArray(items)) {
        throw new Error(`remotenow: unexpected API response on page ${page} (missing data.items array)`);
      }
      if (items.length === 0) {
        if (payload?.data?.gated) stopReason = 'gated';
        break;
      }

      let reachedCutoff = false;
      for (const item of items) {
        const job = normalizeRemotenowJob(item);
        if (!job) continue;
        if (job.postedAt !== undefined && job.postedAt < cutoffTs) {
          reachedCutoff = true;
          continue;
        }
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      if (reachedCutoff) break;
      if (payload?.data?.gated) {
        stopReason = 'gated';
        break;
      }
      if (page === maxPages) {
        stopReason = 'page-cap';
        break;
      }
      await (ctx.sleep ? ctx.sleep(PAGE_DELAY_MS) : sleep(PAGE_DELAY_MS));
    }

    if (stopReason === 'page-cap') {
      console.warn(`[remotenow] Reached page cap (${maxPages}); results may be incomplete.`);
      markTruncated(jobs, 'page-cap');
    } else if (stopReason === 'gated') {
      console.warn('[remotenow] API returned data.gated=true; unauthenticated listing walk is incomplete.');
      markTruncated(jobs, 'gated');
    }

    return jobs;
  },
};
