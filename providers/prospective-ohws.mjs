// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// prospective.ch OHWS provider — the JSON web service (prospective Software AG,
// a Swiss ATS) that the vendor's newer career sites read, as distinct from the
// server-rendered `<tenant>.prospective.ch` listing that `providers/prospective.mjs`
// parses. Targets `tracked_companies:` — one entry per employer.
//
// Two different products of the same vendor, so two providers: the HTML one
// already excludes the `ohws` subdomain from its tenant set, and nothing in a
// `<tenant>.prospective.ch` URL reaches this service or the other way round.
//
// ── The endpoint ─────────────────────────────────────────────────────────────
//   GET https://ohws.prospective.ch/public/v1/medium/<mediumId>/jobs
//         ?lang=<code>&offset=<n>&limit=<n>
//
// The host is one fixed service host for every tenant; what identifies a tenant
// is the numeric `mediumId` in the path (Raiffeisen Switzerland is 1950,
// measured 2026-12-14). No auth, no cookie, no key.
//
// Response: `{ medium_id, medium_name, offset, total, jobs: [...], filtercount }`.
// Walked with `offset`/`limit`; an offset past the end answers `jobs: []`, which
// is the walk's own natural end. `total` bounds the loop but is never taken as
// proof the walk is complete.
//
// ── `lang` is required, and it is NOT a content selector ─────────────────────
// Omitting `lang` is an HTTP 400, so the provider always sends one. It would be
// easy to read it as "give me this language's version of every posting"; it is
// not. Measured live across de/en/fr/it on one tenant: every language returns
// the SAME postings with the SAME ids and the SAME titles, each carrying its own
// `language` field ("fr" on a French posting even when `lang=de` was asked).
// A posting exists in exactly one language here, so there are no language
// variants to return and the provider sends one `lang` only.
//
// What `lang` does change is the UI path segment of `links.directlink`
// (`/offene-stellen/` for de and en, `/postes/` for fr, `/posti/` for it, all on
// the same tenant). Since that link is `Job.url` and therefore the dedup key, a
// provider that varied the parameter would file one posting under up to four
// URLs across scans. So LANG is a module constant, not config: `en` resolves to
// the tenant's own default path (byte-identical to `de` on the measured tenant)
// and the resulting link answers 200.
//
// ── Fields ───────────────────────────────────────────────────────────────────
// `links.directlink` is the posting on the employer's own careers domain and is
// the canonical URL. `szas.sza_apply_link` is the same opening on whatever ATS
// the employer applies through (a Workday tenant on the measured board) and is
// used only when the directlink is missing or not https — both are the
// employer, and the careers page is the shorter path to them.
//
// The per-posting `szas` map carries the whole job ad — `sza_introduction`,
// `sza_tasks`, `sza_requirements` — in the LIST payload, so `description` is
// filled with no extra request and the provider stays zero-token. The values are
// entity-escaped HTML and go through the shared decoder and htmlToText.
//
// Location comes from the `sza_location.*` parts (city, region, country) rather
// than from `attributes`: attribute keys are tenant-defined and partly German
// (`arbeitsort`, `beschaeftigungsart`), so they are not portable. Country is
// reported in the posting's own language ("Suisse"), as given.
//
// `sza_employment_type` is also localized ("Emploi fixe", "Festanstellung"), so
// it is handed to the shared normalizer, which maps what it recognizes and
// leaves the key off otherwise — never inferred from the title.

import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { identityId } from './_ids.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const SERVICE_HOST = 'ohws.prospective.ch';
const MEDIUM_RE = /^\d{1,12}$/;
const MEDIUM_PATH_RE = /\/medium\/(\d{1,12})(?:\/|$)/;
// See the header: pinned so one posting keeps one URL across scans.
const LANG = 'en';
const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 30; // 3,000 postings; the largest board measured was 150
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 200;

/**
 * Resolve the tenant's medium id from an entry.
 *
 * The service host is a literal in this module, so nothing about the host comes
 * from config and there is no origin to rebuild: the only config-derived part
 * is the medium id, which has to match MEDIUM_RE before it is interpolated. The
 * id may be given directly (`prospective_ohws: { medium: 1950 }`) — which is how
 * an entry keeps the employer's branded careers_url — or read out of an
 * `ohws.prospective.ch` URL, where it is taken as an opaque id and the rest of
 * the path is discarded, never inspected for shape.
 *
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveMedium(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const configured = entry?.prospective_ohws?.medium;
  if (configured !== undefined && configured !== null) {
    const s = String(configured).trim();
    return MEDIUM_RE.test(s) ? s : null;
  }
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let url;
    try {
      url = new URL(raw.trim());
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    if (url.hostname.replace(/\.$/, '').toLowerCase() !== SERVICE_HOST) continue;
    const m = MEDIUM_PATH_RE.exec(url.pathname);
    if (m) return m[1];
  }
  return null;
}

/** @param {string} medium @param {number} offset @returns {string} */
export function jobsUrl(medium, offset) {
  return `https://${SERVICE_HOST}/public/v1/medium/${medium}/jobs?lang=${LANG}&offset=${offset}&limit=${PAGE_SIZE}`;
}

/** @param {any} entry @returns {number} */
export function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

/** @param {unknown} value @returns {number | undefined} */
export function toEpochMs(value) {
  if (!value || typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** First usable string in a szas/attributes value, which may be a string or an array. */
function firstString(value) {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    for (const v of value) if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/**
 * "Lausanne, Vaud, Suisse" from the sza_location parts, each place once and in
 * order, skipping a part that merely repeats the previous one.
 * @param {Record<string, unknown>} szas
 * @returns {string}
 */
export function buildLocation(szas) {
  const parts = [
    firstString(szas?.['sza_location.city']),
    firstString(szas?.['sza_location.region']),
    firstString(szas?.['sza_location.country']),
  ].filter(Boolean);
  const unique = parts.filter((p, i) => i === 0 || p.toLowerCase() !== parts[i - 1].toLowerCase());
  // Nothing structured: the free-text line is better than an empty location.
  return unique.length ? decodeEntities(unique.join(', ')) : decodeEntities(firstString(szas?.sza_location));
}

/**
 * The job ad, assembled from the sections the list payload already carries.
 * @param {Record<string, unknown>} szas
 * @returns {string}
 */
export function buildDescription(szas) {
  const sections = ['sza_introduction', 'sza_tasks', 'sza_requirements']
    .map((key) => firstString(szas?.[key]))
    .filter(Boolean);
  return sections.length ? htmlToText(sections.join('\n\n')) : '';
}

/** @param {unknown} raw @returns {string} */
function usableUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}

/**
 * Normalize one page of the service's `jobs` array.
 *
 * The caller has already established that `jobs` is an array, which is the
 * empty-vs-broken split: a present-and-empty array is an empty board, a missing
 * or wrong-typed one throws there. Here a single malformed posting is dropped
 * and the rest of the page stands.
 *
 * @param {any[]} rows
 * @param {string} company
 * @param {string} medium
 * @returns {import('./_types.js').Job[]}
 */
export function parseJobs(rows, company, medium) {
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const szas = row.szas && typeof row.szas === 'object' ? row.szas : {};
    const title = decodeEntities(firstString(row.title) || firstString(szas.sza_title));
    if (!title) continue;
    // The careers page first; the apply link is the same employer, one hop on.
    const url = usableUrl(row?.links?.directlink) || usableUrl(szas['sza_apply_link']);
    if (!url) continue;

    const description = buildDescription(szas);
    const postedAt = toEpochMs(row.start_date);
    const language = firstString(row.language);

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url,
      company,
      location: buildLocation(szas),
      ...(description ? { description } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(language ? { language } : {}),
      ...employmentTypeField(firstString(szas['sza_employment_type'])),
    };

    const postingId = identityId(row.id);
    if (postingId !== null) {
      job.listingIdentity = { ats_provider: 'prospective-ohws', board_slug: medium, posting_id: postingId };
    }
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'prospective-ohws',

  detect(entry) {
    const medium = resolveMedium(entry);
    // Only claims the service host (or an explicit medium id). A tenant's own
    // branded careers domain names nothing about this service and is never
    // auto-claimed; pair it with `prospective_ohws: { medium: N }`.
    return medium ? { url: jobsUrl(medium, 0) } : null;
  },

  async fetch(entry, ctx) {
    const medium = resolveMedium(entry);
    if (!medium) {
      throw new Error(
        `prospective-ohws: ${entry?.name ?? 'entry'} needs an https ${SERVICE_HOST}/public/v1/medium/<id>/ url or prospective_ohws.medium`,
      );
    }
    const company = String(entry?.name ?? '');
    const ctxMax = Number.isInteger(ctx?.maxPages) && Number(ctx.maxPages) > 0 ? Number(ctx.maxPages) : Infinity;
    const entryMax = resolveMaxPages(entry);
    const maxPages = Math.min(entryMax, ctxMax);

    /** @type {import('./_types.js').Job[]} */
    const jobs = [];
    const seen = new Set();
    let stopReason = 'complete';
    let total;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      // A ctx.fetch* rejection is left unwrapped: verify-portals identifies its
      // own probe budget cut-off by the error's type.
      const body = await fetchJsonWithRetry(ctx, jobsUrl(medium, page * PAGE_SIZE), {
        redirect: 'error',
        headers: { accept: 'application/json' },
      });
      const rows = body && typeof body === 'object' && Array.isArray(body.jobs) ? body.jobs : null;
      if (!rows) {
        const got = body && typeof body === 'object' ? Object.keys(body).join(', ') : typeof body;
        throw new Error(`prospective-ohws: unexpected response for medium ${medium} — expected jobs[], got: [${got}]`);
      }
      if (typeof body.total === 'number' && Number.isFinite(body.total)) total = body.total;

      for (const job of parseJobs(rows, company, medium)) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      // The source's own page shape ends the walk: a short page is the last
      // one. Never the post-filter row count, which a dropped row would shorten.
      if (rows.length < PAGE_SIZE) break;
      if (page + 1 >= maxPages) stopReason = 'cap';
    }

    if (stopReason === 'cap') {
      markTruncated(jobs, 'page-cap', { fetched: jobs.length, ...(total !== undefined ? { total } : {}) });
      // Tied to the entry/default ceiling only — never to a ctx.maxPages probe cap.
      if (!Number.isFinite(ctxMax) || entryMax <= ctxMax) {
        console.error(
          `⚠️  prospective-ohws: ${company || medium} stopped at max_pages=${entryMax} (${jobs.length} jobs${
            total !== undefined ? ` of ${total}` : ''
          }) — raise max_pages on this entry for more`,
        );
      }
    }
    return jobs;
  },
};
