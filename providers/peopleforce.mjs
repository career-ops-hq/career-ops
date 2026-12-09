// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// PeopleForce provider — a single-company ATS adapter for `tracked_companies:`
// entries, reading the public per-tenant careers feed.
// Auto-detects `https://<tenant>.peopleforce.io` and any page under it
// (usually `/careers`).
//
//   GET https://<tenant>.peopleforce.io/careers.json
//   → [{ id, title, department: { id, name }, division: { id, name } | null,
//        work_type: { id, name } | null, location: { id, name } | null,
//        vacancy_url, apply_url, created_at }]
//
// No token is needed. The feed lists every open vacancy in one response: it
// has no paging, and ignores `page` / `per_page` (the HTML board pages 10 at a
// time, the feed does not). PeopleForce's documented Careers API
// (app.peopleforce.io/api/careers/v1) needs a company API key and is not used.
//
// The description lives only on the per-vacancy detail endpoint
//
//   GET https://<tenant>.peopleforce.io/careers/v/<id>.json
//   → the feed row plus description_html and description_plain (its text form)
//
// which answers 404 {"error":"Not found"} once the vacancy is closed. It is
// fetched only on opt-in, per entry:
//
//   peopleforce:
//     fetchDetails: true   # fetch each vacancy's detail JSON for its description
//     detailLimit: 25      # 1..100, default 25
//
// Only for the vacancies the scan's own title filter keeps (ctx.titleWanted),
// paced, retried, never while a health probe runs (ctx.maxPages), and a failed
// detail request keeps the vacancy without a description.
//
// An unknown tenant answers 302 to `<tenant>.peopleforce.io/404`. The feed
// request uses redirect:'manual' to read that Location without following it,
// and maps that one redirect to a 404 so dead-boards.mjs can cache the dead
// board.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { intInRange } from './_config-utils.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { departmentTeamFields } from './_department-team.mjs';

const PEOPLEFORCE_HOST_RE = /^([a-z0-9][a-z0-9-]*)\.peopleforce\.io$/;

// app.peopleforce.io is the product itself, and the host of the keyed Careers
// API; it is never a tenant's careers board. Every other subdomain is read as a
// tenant: a name that is not one answers like an unknown tenant (302 to /404).
const APP_SUBDOMAIN = 'app';

const DEFAULT_DETAIL_LIMIT = 25;
const MAX_DETAIL_LIMIT = 100;
const DETAIL_PACE_MS = 250;

/**
 * The tenant a `*.peopleforce.io` hostname names, or null for any other host
 * and for app.peopleforce.io. Shared with liveness-api.mjs.
 *
 * @param {string} hostname
 * @returns {string | null}
 */
export function peopleForceTenantOf(hostname) {
  if (typeof hostname !== 'string') return null;
  const tenant = PEOPLEFORCE_HOST_RE.exec(hostname.replace(/\.$/, '').toLowerCase())?.[1];
  return tenant && tenant !== APP_SUBDOMAIN ? tenant : null;
}

/**
 * The tenant subdomain from the entry's `api:` or `careers_url`, or null.
 *
 * @param {any} entry
 * @returns {string | null}
 */
function resolveTenant(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const rawApi = typeof entry.api === 'string' ? entry.api : '';
  const rawCareers = typeof entry.careers_url === 'string' ? entry.careers_url : '';
  const raw = (rawApi || rawCareers).trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;
  return peopleForceTenantOf(parsed.hostname);
}

/** @param {string} tenant */
function feedUrl(tenant) {
  return `https://${tenant}.peopleforce.io/careers.json`;
}

/**
 * The detail endpoint of one vacancy. Shared with liveness-api.mjs.
 *
 * @param {string} tenant
 * @param {string} id - a decimal vacancy id (see peopleForceVacancyId)
 */
export function peopleForceDetailUrl(tenant, id) {
  return `https://${tenant}.peopleforce.io/careers/v/${id}.json`;
}

/**
 * The vacancy id in its one canonical decimal form, or null. The feed gives
 * it as a number; a decimal string is accepted too. Anything else (zero, a
 * sign, padding, a non-decimal string) has no stable posting URL.
 *
 * @param {unknown} id
 * @returns {string | null}
 */
export function peopleForceVacancyId(id) {
  if (typeof id === 'number') return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
  if (typeof id === 'string' && /^[1-9][0-9]*$/.test(id)) return id;
  return null;
}

/**
 * The description text of a detail response for vacancy `id`, or ''. The
 * body must be that vacancy's: another id gives ''. `description_plain` is
 * PeopleForce's own text rendering of `description_html`, with the paragraphs,
 * headings and `* ` / `** ` list items kept. It is kept whole, like greenhouse
 * and lever bodies: the description filters read its end too.
 *
 * The rendering keeps every `&nbsp;` of the HTML as U+00A0, often between two
 * words ("you will provision"), where content_filter's substring match
 * would miss a two-word keyword. Those become plain spaces; line breaks stay.
 *
 * @param {any} detail
 * @param {string} id
 * @returns {string}
 */
export function peopleForceDescription(detail, id) {
  if (!detail || typeof detail !== 'object' || peopleForceVacancyId(detail.id) !== id) return '';
  if (typeof detail.description_plain !== 'string') return '';
  return detail.description_plain.replace(/[   ]/g, ' ').trim();
}

/**
 * The entry's `peopleforce:` options.
 *
 * @param {any} entry
 * @returns {{ fetchDetails: boolean, detailLimit: number }}
 */
function parseConfig(entry) {
  const cfg = entry?.peopleforce && typeof entry.peopleforce === 'object' ? entry.peopleforce : {};
  return {
    fetchDetails: cfg.fetchDetails === true,
    detailLimit: intInRange(cfg.detailLimit, DEFAULT_DETAIL_LIMIT, 1, MAX_DETAIL_LIMIT),
  };
}

/**
 * The `name` of a `{ id, name }` reference, trimmed, or ''.
 *
 * @param {unknown} ref
 * @returns {string}
 */
function refName(ref) {
  const name = ref && typeof ref === 'object' ? /** @type {any} */ (ref).name : undefined;
  return typeof name === 'string' ? name.trim() : '';
}

/**
 * Parse a `/careers.json` response. Exported for unit tests.
 *
 * - `[]` is an empty board; any other body throws, naming what it got.
 * - url: `https://<tenant>.peopleforce.io/careers/v/<id>`. The feed's own
 *   `vacancy_url` adds a title slug and a `?source=` tracking parameter; the
 *   page answers without both, and the short form does not change when the
 *   vacancy is renamed. Rows without a title or a decimal `id` are dropped.
 * - location: the tenant's office name (`location.name`, e.g. "Warsaw HQ",
 *   "Remote"), as given.
 * - employmentType: from `work_type.name`, free text per tenant.
 * - department: `department.name`.
 * - postedAt: `created_at`, epoch ms.
 *
 * @param {any} json
 * @param {string} companyName
 * @param {string} tenant
 * @returns {import('./_types.js').Job[]}
 */
export function parsePeopleForceResponse(json, companyName, tenant) {
  if (!Array.isArray(json)) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`peopleforce: unexpected response for ${companyName} — expected an array of vacancies, got: [${got}]`);
  }

  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  for (const row of json) {
    if (!row || typeof row !== 'object') continue;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const id = peopleForceVacancyId(row.id);
    if (!title || !id) continue;

    const createdAt = row.created_at;
    const postedAt = typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt > 0 ? createdAt : undefined;

    jobs.push({
      title,
      url: `https://${tenant}.peopleforce.io/careers/v/${id}`,
      company: companyName,
      location: refName(row.location),
      ...employmentTypeField(refName(row.work_type)),
      ...departmentTeamFields(row.department?.name),
      ...(postedAt !== undefined ? { postedAt } : {}),
      listingIdentity: { ats_provider: 'peopleforce', board_slug: tenant, posting_id: id },
    });
  }
  return jobs;
}

/**
 * Fill `description` from each vacancy's detail endpoint, for the vacancies
 * the scan's title filter keeps, up to `detailLimit`. Best effort: a failed
 * request leaves that vacancy as the feed gave it.
 *
 * @param {import('./_types.js').Job[]} jobs
 * @param {string} tenant
 * @param {string} name
 * @param {number} detailLimit
 * @param {import('./_types.js').ProviderCtx} ctx
 */
async function addDescriptions(jobs, tenant, name, detailLimit, ctx) {
  const titleWanted = typeof ctx?.titleWanted === 'function' ? ctx.titleWanted : null;
  const wanted = titleWanted ? jobs.filter((job) => titleWanted(job.title)) : jobs;
  const candidates = wanted.slice(0, detailLimit);
  if (wanted.length > candidates.length) {
    console.warn(`⚠️  peopleforce: ${name}: ${wanted.length} vacancies qualify for descriptions; fetched ${candidates.length}, raise peopleforce.detailLimit on this entry for the rest`);
  }
  for (let i = 0; i < candidates.length; i++) {
    if (i > 0) await sleep(DETAIL_PACE_MS, ctx);
    const job = candidates[i];
    const id = /** @type {string} */ (job.listingIdentity?.posting_id);
    try {
      const detail = await fetchJsonWithRetry(ctx, peopleForceDetailUrl(tenant, id), { redirect: 'error' });
      const description = peopleForceDescription(detail, id);
      if (description) job.description = description;
    } catch {
      // A description is an enrichment only; the vacancy stays as listed.
    }
  }
}

/** @type {Provider} */
export default {
  id: 'peopleforce',

  detect(entry) {
    const tenant = resolveTenant(entry);
    return tenant ? { url: feedUrl(tenant) } : null;
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) {
      throw new Error(`peopleforce: cannot derive the board for ${entry?.name} — set careers_url to https://<tenant>.peopleforce.io/careers`);
    }
    const url = feedUrl(tenant);
    let json;
    try {
      // redirect:'manual' never follows: a 3xx comes back as an error carrying
      // .status and .location, read below.
      json = await fetchJsonWithRetry(ctx, url, { redirect: 'manual' });
    } catch (err) {
      const status = /** @type {any} */ (err)?.status;
      if (typeof status === 'number' && status >= 300 && status < 400) {
        const location = String(/** @type {any} */ (err).location || '');
        let notFound = false;
        try {
          const target = new URL(location, url);
          notFound = target.hostname === `${tenant}.peopleforce.io` && target.pathname === '/404';
        } catch { /* unparseable Location: not the known dead-tenant redirect */ }
        const deadErr = new Error(`peopleforce: ${url} redirected (${status} -> ${location})${notFound ? ' — no such tenant' : ''}`);
        if (notFound) /** @type {any} */ (deadErr).status = 404;
        throw deadErr;
      }
      throw err;
    }
    const jobs = parsePeopleForceResponse(json, entry.name, tenant);

    // A probe asks "is the board alive", which the feed already answered.
    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
    const { fetchDetails, detailLimit } = parseConfig(entry);
    if (fetchDetails && !probing) await addDescriptions(jobs, tenant, entry.name, detailLimit, ctx);
    return jobs;
  },
};
