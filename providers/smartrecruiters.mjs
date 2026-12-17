// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// SmartRecruiters provider — hits the public postings API.
// Auto-detects from careers_url pattern
// `https://(careers|jobs).smartrecruiters.com/<slug>`. A tracked_companies
// entry can also set `provider: smartrecruiters` explicitly to bypass
// detection (useful when the public careers URL is a branded custom domain).
//
// The list payload carries NO description body. Boards that need it opt in
// via tracked_companies config (mirrors vdab):
//
//   smartrecruiters:
//     fetchDetails: true   # fetch each posting's detail JSON for descriptions
//     detailLimit: 25      # max detail calls per sweep when fetchDetails=true
//
// Detail enrichment answers "what does this job say", not "is this endpoint
// alive" — it is skipped entirely while verify-portals is probing, and runs
// in small batches so a 400-posting board cannot hammer the shared API host.
//
// The walk reads 100 postings a page until the board proves it is done
// (providers/_paginate.mjs): a short or empty page, or a page of ids already
// seen. `totalFound` is passed on for reporting only, never an end rule. There
// is no page cap: Bosch listed 5,104 on 2026-11-10 and one board 25,125 on
// 2026-11-18 (served past offset 10,000), and a fixed count silently cut every
// such board. An entry's
// `max_pages` / `max_jobs` is an explicit sample, reported as a partial read.

import { intInRange } from './_config-utils.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { workplaceField } from './_workplace-type.mjs';
import { departmentTeamFields } from './_department-team.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { coerceId } from './_ids.mjs';
import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { paginate, reportWalks, scalarId } from './_paginate.mjs';

const ALLOWED_SMARTRECRUITERS_HOSTS = new Set(['api.smartrecruiters.com']);
const SR_CAREERS_HOSTS = new Set(['careers.smartrecruiters.com', 'jobs.smartrecruiters.com']);
const SR_PAGE_SIZE = 100;
const SR_DETAIL_BATCH = 5;
// A big board can mean hundreds of list requests to one public API host, so the
// walk spaces its pages and retries a transient failure (429, 5xx, a dropped
// connection) a bounded number of times, as oraclecloud.mjs does. A page that
// still fails ends the board with that error, never as a partial board.
const SR_INTER_PAGE_DELAY_MS = 250;
const SR_RETRY_POLICY = { retries: 3 };

// NaN-safe Date.parse, as in greenhouse.mjs and ashby.mjs, but strings only:
// Date.parse on an object whose toString is not callable throws, and one bad
// row must not abort the whole board.
function toEpochMs(value) {
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * @param {any} entry
 * @returns {{ fetchDetails: boolean, detailLimit: number }}
 */
function parseSmartRecruitersConfig(entry) {
  const cfg = (entry && entry.smartrecruiters) || {};
  return {
    fetchDetails: cfg.fetchDetails === true,
    detailLimit: intInRange(cfg.detailLimit, 25, 1, 100),
  };
}

/**
 * Extracts the best plain-text description from a posting-detail response.
 *
 * The detail payload nests HTML bodies under `jobAd.sections`, keyed by a
 * fixed section set (companyDescription, jobDescription, qualifications,
 * additionalInformation). Joined in that order — company context first,
 * call-to-action last — then stripped by the shared pipeline.
 *
 * @param {any} detail
 * @returns {string}
 */
export function extractDescription(detail) {
  const sections = detail?.jobAd?.sections;
  if (!sections || typeof sections !== 'object') return '';
  const parts = [];
  for (const key of ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation']) {
    const text = sections[key]?.text;
    if (typeof text === 'string' && text.trim()) parts.push(text);
  }
  if (parts.length === 0) return '';
  return htmlToText(parts.join('\n'));
}

function assertSmartRecruitersUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`smartrecruiters: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`smartrecruiters: URL must use HTTPS: ${url}`);
  if (parsed.username || parsed.password || parsed.port) {
    throw new Error(`smartrecruiters: URL must not specify credentials or a custom port: ${url}`);
  }
  if (!ALLOWED_SMARTRECRUITERS_HOSTS.has(parsed.hostname)) {
    throw new Error(`smartrecruiters: untrusted hostname "${parsed.hostname}" — must be one of: ${[...ALLOWED_SMARTRECRUITERS_HOSTS].join(', ')}`);
  }
  return url;
}

function resolveSlug(entry) {
  // entry.api takes precedence over careers_url (mirrors greenhouse/ashby) so a
  // branded page (e.g. https://jobs.continental.com) can stay as careers_url
  // while the SmartRecruiters slug is pinned via
  // api: https://careers.smartrecruiters.com/<slug> in portals.yml.
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:') continue;
    if (parsed.username || parsed.password || parsed.port) continue;
    if (!SR_CAREERS_HOSTS.has(parsed.hostname)) continue;
    const slug = parsed.pathname.split('/').filter(Boolean)[0];
    if (slug) return slug;
  }
  return null;
}

function buildPostingsUrl(slug, offset = 0) {
  return `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=${SR_PAGE_SIZE}&offset=${offset}&status=PUBLIC`;
}

function buildPostingDetailUrl(slug, id) {
  const seg = safeEncodeURIComponent(id);
  if (seg === null) return null;
  return `https://api.smartrecruiters.com/v1/companies/${slug}/postings/${seg}`;
}

/**
 * The posting's ATS-native identity: the configured company slug and the
 * posting `id` from the payload, never parsed out of a URL. Exported for unit
 * tests. Returns undefined unless both halves are clean nonempty strings (no
 * surrounding whitespace, no control characters), the shape
 * listing-fingerprint.mjs accepts, so an unusable id falls back to URL dedup.
 *
 * @param {string | null | undefined} slug
 * @param {unknown} id
 * @returns {{ats_provider: 'smartrecruiters', board_slug: string, posting_id: string} | undefined}
 */
export function smartRecruitersListingIdentity(slug, id) {
  const clean = (v) => typeof v === 'string' && v !== '' && v === v.trim() && !/[\u0000-\u001f\u007f]/u.test(v);
  if (!clean(slug) || !clean(id)) return undefined;
  return { ats_provider: 'smartrecruiters', board_slug: /** @type {string} */ (slug), posting_id: /** @type {string} */ (id) };
}

function resolveApiUrl(entry) {
  const slug = resolveSlug(entry);
  return slug ? buildPostingsUrl(slug, 0) : null;
}

/** @type {Provider} */
export default {
  id: 'smartrecruiters',

  detect(entry) {
    const apiUrl = resolveApiUrl(entry);
    return apiUrl ? { url: apiUrl } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`smartrecruiters: cannot derive API URL for ${entry?.name}`);

    // One walk to the board's proven end. A health probe (ctx.maxPages) is a
    // silent one-page bound the helper applies; an entry max_pages/max_jobs is
    // a reported sample.
    const walk = await paginate(ctx, entry, {
      start: 0,
      idOf: (job) => job.url,
      // A ref-only posting (no id) is keyed by its ref, so a re-served page of
      // them reads as "nothing new"; a row with neither is fingerprinted.
      rowId: (row) => scalarId(row?.id) ?? scalarId(row?.ref),
      delayMs: SR_INTER_PAGE_DELAY_MS,
      fetchPage: async (offset) => {
        const apiUrl = buildPostingsUrl(slug, offset);
        assertSmartRecruitersUrl(apiUrl);
        const json = await fetchJsonWithRetry(ctx, apiUrl, { redirect: 'error' }, SR_RETRY_POLICY);
        // Throws on a page that is not { content: [...] }.
        const items = parseSmartRecruitersResponse(json, entry.name, slug);
        // Progress is judged on the raw rows, so a malformed row the parser
        // drops neither ends the walk nor shifts the next offset.
        const rows = json.content;
        return {
          items,
          rows,
          total: Number.isSafeInteger(json?.totalFound) && json.totalFound >= 0 ? json.totalFound : null,
          next: rows.length < SR_PAGE_SIZE ? null : offset + rows.length,
        };
      },
    });
    const all = walk.items;

    // Detail enrichment answers "what does this job say", not "is this
    // endpoint alive" — skip it entirely while probing so it never spends
    // budget a liveness check has no use for (same rule as vdab).
    const { fetchDetails, detailLimit } = parseSmartRecruitersConfig(entry);
    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
    if (fetchDetails && !probing) {
      const jobs = all.filter((job) => job.id).slice(0, detailLimit);
      for (let i = 0; i < jobs.length; i += SR_DETAIL_BATCH) {
        const batch = jobs.slice(i, i + SR_DETAIL_BATCH);
        await Promise.all(batch.map(async (job) => {
          try {
            const detailUrl = buildPostingDetailUrl(slug, job.id);
            if (!detailUrl) return;
            assertSmartRecruitersUrl(detailUrl);
            const detail = await ctx.fetchJson(detailUrl, { redirect: 'error' });
            const description = extractDescription(detail);
            if (description) job.description = description;
          } catch {
            // Detail fetch is an enrichment only. Keep the listing result.
          }
        }));
      }
    }

    // The raw posting id drove the detail calls above and stays out of the
    // pipeline's Job rows (vdab strips its id the same way). The payload's own
    // string id survives only as the posting half of the ATS-native identity
    // scan.mjs dedups on (docs/listing-fingerprint.md), next to the configured
    // board slug; a numeric payload id was coerced for the detail call and
    // gets no identity.
    const jobs = all.map(({ id, postingId, ...job }) => {
      const listingIdentity = smartRecruitersListingIdentity(slug, postingId);
      return listingIdentity ? { ...job, listingIdentity } : job;
    });
    // Canonical shape read by lib/board-truncation.mjs, so scan.mjs logs a
    // sampled board as `partial` instead of `reachable`.
    return reportWalks(jobs, 'smartrecruiters', entry.name, [walk.truncated]);
  },
};

/**
 * Parse a SmartRecruiters /postings response. Exported for unit tests.
 *
 * SmartRecruiters returns:
 *   { content: [{ id, name, ref, refNumber, language: { code },
 *                 location: { fullLocation?, city?, region?, country?, remote?, hybrid? } }] }
 *
 * - requisitionId: `refNumber`, the employer's requisition id. It is stable
 *   across re-releases of one requisition (each re-release gets a new posting
 *   `id`), and shared by every language version of it.
 * - language: `language.code`, the language code of the posting's text (`de`,
 *   `en-GB`, `pt-BR`).
 *
 * Both keys are omitted when the payload carries no usable value.
 *
 * - location: prefer `fullLocation`; else assemble from city/region/country
 *   parts (skipping empties); append "Hybrid" when `location.hybrid` is true,
 *   else "Remote" when `location.remote` is true.
 * - workplaceType: from the same two flags, which every posting on the boards
 *   read on 2026-11-27 carried and never set together (Freshworks, ServiceNow,
 *   Wise, Experian, Canva, BoschGroup, Sixt, Ubisoft2): `hybrid` → hybrid,
 *   `remote` → remote, both false → onsite. Omitted unless both flags are
 *   booleans, so a payload missing either one stays unknown to
 *   workplace_filter instead of being read as one type.
 * - url: `j.ref` is an `api.smartrecruiters.com/v1/companies/<slug>/postings/<id>`
 *   URL — rewrite to the public `jobs.smartrecruiters.com/<slug>/<id>-<title-slug>`.
 *   The public site has no `/postings/` segment; carrying it over yields a 404,
 *   which the liveness checker then reports as an expired posting (#1612).
 *   SmartRecruiters resolves the page by id alone, so the trailing title slug is
 *   cosmetic. If `ref` is missing or untrusted, synthesise the same shape from
 *   the configured company slug + posting id. The display name is only a
 *   fallback for callers that do not supply a company slug.
 *   A posting that needs the fallback and has an unencodable ID (a lone
 *   surrogate) is omitted, so the result can be shorter than `content`.
 *
 * @param {any} json
 * @param {string} companyName
 * @param {string} [companySlug] Already-escaped URL.pathname segment from resolveSlug.
 * @returns {Array<{title: string, url: string, company: string, location: string, id?: string, postingId?: string, requisitionId?: string, language?: string, workplaceType?: 'remote' | 'hybrid' | 'onsite'}>}
 */
export function parseSmartRecruitersResponse(json, companyName, companySlug) {
  // { content: [] } is an empty page. Any other envelope ({}, { error }, a bare
  // string) is a changed or failing API and must not read as a board with no
  // open roles (ADDING_A_PROVIDER.md, "Defensive parsing"; #6906).
  const items = json && Array.isArray(json.content) ? json.content : null;
  if (!items) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`smartrecruiters: unexpected response for ${companyName} — expected content[], got: [${got}]`);
  }
  return items.flatMap(j => {
    if (!j || typeof j !== 'object') return [];
    const loc = j.location || {};
    const fullLocation = String(loc.fullLocation || '').split(',').map((part) => part.trim()).filter(Boolean).join(', ')
      || [loc.city, loc.region, loc.country].map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean).join(', ');
    // A hybrid posting has remote: false and hybrid: true, so reading `remote`
    // alone showed it as onsite, and workplace_filter saw no type at all.
    const workModel = loc.hybrid === true ? 'Hybrid' : loc.remote ? 'Remote' : '';
    const location = [fullLocation, workModel].filter(Boolean).join(', ');
    // Both flags must be booleans: a payload carrying only one says nothing
    // about the other, so it stays unknown rather than being filtered as one
    // type (remote: true alone would otherwise fail allow: [hybrid]).
    const flagsKnown = typeof loc.remote === 'boolean' && typeof loc.hybrid === 'boolean';
    const workplaceType = !flagsKnown ? undefined
      : loc.hybrid ? 'hybrid'
      : loc.remote ? 'remote'
      : 'onsite';
    const rawTitle = typeof j.name === 'string' ? j.name.trim() : '';
    // A row without a usable title is malformed: skip it, keep its neighbors.
    if (!rawTitle) return [];
    const slugified = rawTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    let url = '';
    if (typeof j.ref === 'string') {
      let parsedRef;
      try { parsedRef = new URL(j.ref); } catch { parsedRef = null; }
      if (parsedRef
          && parsedRef.protocol === 'https:'
          && !parsedRef.username
          && !parsedRef.password
          && !parsedRef.port
          && parsedRef.hostname === 'api.smartrecruiters.com'
          && parsedRef.pathname.startsWith('/v1/companies/')) {
        // /v1/companies/<slug>/postings/<id> → <slug>, <id>
        const parts = parsedRef.pathname.slice('/v1/companies/'.length).split('/').filter(Boolean);
        const [refSlug, postings, refId] = parts;
        if (parts.length === 3 && refSlug && postings === 'postings' && refId) {
          url = `https://jobs.smartrecruiters.com/${refSlug}/${refId}${slugified ? `-${slugified}` : ''}`;
        }
      }
    }
    if (!url && j.id) {
      const fallbackSlug = companySlug || (companyName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (fallbackSlug) {
        const encodedId = safeEncodeURIComponent(j.id);
        if (encodedId === null) return [];
        url = `https://jobs.smartrecruiters.com/${fallbackSlug}/${encodedId}${slugified ? `-${slugified}` : ''}`;
      }
    }
    // A row with neither a usable ref nor a usable id has no URL to open.
    if (!url) return [];
    const requisitionId = coerceId(j.refNumber);
    const language = coerceId(j.language?.code);
    // releasedDate is the posting's publish time. Without it every row was
    // undated, and the posting-age and --since filters pass an undated row.
    const postedAt = toEpochMs(j.releasedDate);
    return [{
      title: rawTitle,
      url,
      location,
      company: companyName,
      ...departmentTeamFields(j.department?.label),
      id: typeof j.id === 'string' || typeof j.id === 'number' ? String(j.id) : undefined,
      // The id exactly as the payload typed it, for the listing identity only:
      // a numeric id is stringified above for the detail call, but identity
      // ids are never coerced (docs/listing-fingerprint.md), so it gets none.
      ...(typeof j.id === 'string' ? { postingId: j.id } : {}),
      ...(requisitionId ? { requisitionId } : {}),
      ...(language ? { language } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...workplaceField(workplaceType),
      // typeOfEmployment.label: "Full-time", "Part-time", "Contract", "Intern".
      // An internship is often labelled "Full-time" with experienceLevel.id
      // "internship" (BoschGroup, 2026-11-22: 18 of the first 100), so that
      // level decides, as Workable's experience level does.
      ...employmentTypeField(j.experienceLevel?.id === 'internship' ? 'Internship' : j.typeOfEmployment?.label),
    }];
  });
}
