// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Higher CandidatePortal provider — a single-company ATS adapter for
// `tracked_companies:`. Employers on Higher (a Nordic recruitment system) have
// a career site at `https://<tenant>.uhigher.com/<lang>/jobs`. The site is an
// Angular app whose HTML carries no postings; it reads them from the public,
// keyless API at `https://api.uhigher.com/api/v1`, and this provider makes the
// same two GET requests:
//
//   1. `companies/context/company_landing_page/<tenant>` -> the company id
//      (`data[0].id`). An unknown tenant answers 404 (thrown); a tenant whose
//      contract has ended answers 403 "Company is not active", read as an empty
//      board.
//   2. `jobs_and_alternative_jobs?company=<id>&publishOnHigher=1&status=active
//      &limit=100&page=<n>` (pages start at 1; page 0 is a server error), which
//      carries each vacancy's full text.
//
// The walk ends on a short page and never past `max_pages` (DEFAULT_MAX_PAGES
// when unset, MAX_PAGES_CAP at most); the source's `total` only informs the
// truncation marker. `applicationDate` is the application deadline, not a
// publication date, so no `postedAt` is set. Employers on their own domain
// (not `*.uhigher.com`) are not detected.
//
//   - name: Example employer
//     careers_url: https://exampleco.uhigher.com/en/jobs
//     max_pages: 20   # optional (100 postings per page, default 20, max 100)

import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const API = 'https://api.uhigher.com/api/v1';
const HOST_RE = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.uhigher\.com$/;
const VENDOR_LABELS = new Set(['www', 'api', 'docs', 'wcs', 'higherjobs', 'global']);
const LANGS = new Set(['sv', 'en', 'no', 'fi', 'da', 'de']);

export const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 400;

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The tenant label of a `<tenant>.uhigher.com` URL in `api` or `careers_url`.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {string | null}
 */
export function resolveTenant(entry) {
  const raw = [entry?.api, entry?.careers_url].find((v) => typeof v === 'string' && v.trim());
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const label = parsed.hostname.toLowerCase().match(HOST_RE)?.[1];
  return label && !VENDOR_LABELS.has(label) ? label : null;
}

/** @param {import('./_types.js').PortalEntry} entry */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** A localized `{ name: { sv, en, ... } }` object read in the company's language. @param {any} obj @param {string} lang */
function localized(obj, lang) {
  const names = obj?.name;
  if (!names || typeof names !== 'object') return '';
  return text(names[lang]) || text(names.sv) || text(names.en) || text(Object.values(names)[0]);
}

/**
 * @param {any} row
 * @param {string} tenant
 * @param {string} company
 * @returns {import('./_types.js').Job | null}
 */
export function parseVacancy(row, tenant, company) {
  if (!row || typeof row !== 'object') return null;
  const title = decodeEntities(text(row.jobTitle));
  const guid = typeof row.guid === 'string' ? row.guid : '';
  const seg = guid && guid === guid.trim() ? safeEncodeURIComponent(guid) : null;
  if (!title || !seg) return null;
  const lang = LANGS.has(row.company?.language) ? row.company.language : 'sv';
  /** @type {import('./_types.js').Job} */
  const job = {
    title,
    url: `https://${tenant}.uhigher.com/${lang}/job-details?job=${seg}`,
    company: text(row.company?.name) || company,
    location: localized(row.jobLocation, lang),
  };
  const description = htmlToText(typeof row.jobDescriptionTemplate === 'string' && row.jobDescriptionTemplate ? row.jobDescriptionTemplate : typeof row.jobDescription === 'string' ? row.jobDescription : '');
  if (description) job.description = description;
  if (!/[\u0000-\u001f\u007f]/u.test(guid)) job.listingIdentity = { ats_provider: 'candidateportal', board_slug: tenant, posting_id: guid };
  return job;
}

/** @type {Provider} */
export default {
  id: 'candidateportal',

  detect(entry) {
    const tenant = resolveTenant(entry);
    return tenant ? { url: `${API}/companies/context/company_landing_page/${tenant}` } : null;
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) throw new Error(`candidateportal: no <tenant>.uhigher.com board in careers_url/api for ${entry?.name}`);
    const rawCtxMaxPages = Number(ctx?.maxPages);
    const probing = rawCtxMaxPages > 0;
    // A positive caller bound is a probe, floored to at least one page so a
    // fractional bound (0.5) never skips the loop.
    const callerMaxPages = probing ? Math.max(1, Math.floor(rawCtxMaxPages)) : 0;
    const pagesToFetch = probing ? Math.min(resolveMaxPages(entry), callerMaxPages) : resolveMaxPages(entry);
    const opts = { redirect: 'error', headers: { Accept: 'application/json' } };

    let landing;
    try {
      landing = await fetchJsonWithRetry(ctx, `${API}/companies/context/company_landing_page/${encodeURIComponent(tenant)}`, opts);
    } catch (err) {
      // Contract ended: 403 {"errors":"Company is not active"}. Any other 403 (a WAF or
      // Cloudflare block) is a failure, not an empty board.
      if (err?.status === 403 && !err?.cfMitigated && /company is not active/i.test(String(err?.body ?? ''))) return [];
      throw err;
    }
    const rows0 = landing && typeof landing === 'object' && Array.isArray(landing.data) ? landing.data : null;
    if (!rows0) {
      throw new Error(`candidateportal: unexpected landing-page response — expected data[], got: [${landing && typeof landing === 'object' ? Object.keys(landing).join(', ') : typeof landing}]`);
    }
    const companyId = rows0[0]?.id;
    if (!Number.isSafeInteger(companyId) || companyId <= 0) throw new Error(`candidateportal: no company id for tenant ${tenant}`);
    const name = text(rows0[0]?.name) || text(entry?.name);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();
    let stoppedAtCap = false;
    for (let page = 1; page <= pagesToFetch; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const json = await fetchJsonWithRetry(ctx, `${API}/jobs_and_alternative_jobs?company=${companyId}&publishOnHigher=1&status=active&limit=${PAGE_SIZE}&page=${page}`, opts);
      const rows = json && typeof json === 'object' && Array.isArray(json.data) ? json.data : null;
      if (!rows) {
        throw new Error(`candidateportal: unexpected jobs response — expected data[], got: [${json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json}]`);
      }
      for (const row of rows) {
        const job = parseVacancy(row, tenant, name);
        if (job && !seen.has(job.url)) {
          seen.add(job.url);
          jobs.push(job);
        }
      }
      if (rows.length < PAGE_SIZE) break;
      if (page === pagesToFetch && !probing) stoppedAtCap = true;
    }
    if (stoppedAtCap) {
      console.warn(`candidateportal: ${entry.name} has more than ${pagesToFetch * PAGE_SIZE} postings; raise max_pages on this entry`);
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
