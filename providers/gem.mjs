// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Gem provider — hits the public GraphQL batch endpoint behind
// jobs.gem.com/<boardId> SPA boards.
//
// Verified live via bare POSTs with no auth headers and no cookies — the
// endpoint is unauthenticated for public boards. Two queries:
//   - JobBoardList(boardId): the listing — title, locations, department,
//     employment/location type, but NO date field.
//   - ExternalJobPostingQuery(boardId, extId): per-job detail, carries
//     firstPublishedTsSec (the postedAt source), plus descriptionHtml,
//     jobPostSectionHtml, and compensationHtml for the job description.
//     Since the endpoint is literally a *batch* endpoint, every job's
//     detail query is folded into ONE extra POST (one operation per extId)
//     rather than N round-trips.
// The `{boardId}/{extId}` URL pattern is confirmed against a real captured
// browser session (page referer for a real job matched this exact shape),
// not just inferred from field naming.

import { htmlToText as sharedHtmlToText } from './_html-to-text.mjs';
import { countryNameFromIso, hasWholeWord as containsWholeWord } from './_country.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { normalizeWorkplaceType, workplaceField } from './_workplace-type.mjs';

const GEM_API_URL = 'https://jobs.gem.com/api/public/graphql/batch';
const ALLOWED_GEM_HOSTS = new Set(['jobs.gem.com', 'api.gem.com']);

const JOB_BOARD_LIST_QUERY = `query JobBoardList($boardId: String!) {
  oatsExternalJobPostings(boardId: $boardId) {
    jobPostings {
      id
      extId
      title
      locations {
        id
        name
        city
        isoCountry
        isRemote
        extId
        __typename
      }
      job {
        id
        department {
          id
          name
          extId
          __typename
        }
        locationType
        employmentType
        __typename
      }
      __typename
    }
    __typename
  }
}
`;

const JOB_DETAIL_QUERY = `query ExternalJobPostingQuery($boardId: String!, $extId: String!) {
  oatsExternalJobPosting(boardId: $boardId, extId: $extId) {
    extId
    firstPublishedTsSec
    descriptionHtml
    jobPostSectionHtml {
      introHtml
      outroHtml
    }
    compensationHtml
    __typename
  }
}
`;

// NaN-safe — firstPublishedTsSec is unix SECONDS, unlike most providers' ms epochs.
function toEpochMsFromSeconds(value) {
  if (value == null) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n * 1000 : undefined;
}

// REST uses ISO timestamps (`first_published_at`); keep invalid/missing dates
// as an omitted field so recency filters do not mistake them for epoch zero.
function toEpochMs(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const parsed = typeof value === 'number' ? value * 1000 : Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

// The shared providers/_html-to-text.mjs pipeline: strip real markup, then
// decode, then strip whatever the decode revealed. Decoding first turned an
// escaped "&lt;" in prose into a tag opener, and the strip then deleted
// everything up to the next ">" — the rest of the paragraph, visa wording
// included.
function htmlToText(html) {
  return sharedHtmlToText(html);
}

// Concatenate intro + body + outro in page order, then append compensationHtml
// as a labeled trailing section (it's a distinct field, not prose that flows
// from the outro). Any absent field is dropped rather than leaving a gap, so
// a posting with only descriptionHtml (the common case) renders identically
// to before this field list was widened.
/** @param {any} posting */
function buildJobDescriptionText(posting) {
  const intro = htmlToText(posting?.jobPostSectionHtml?.introHtml);
  const body = htmlToText(posting?.descriptionHtml);
  const outro = htmlToText(posting?.jobPostSectionHtml?.outroHtml);
  const compensation = htmlToText(posting?.compensationHtml);

  const text = [intro, body, outro].filter(Boolean).join('\n\n');
  return compensation ? [text, `Compensation: ${compensation}`].filter(Boolean).join('\n\n') : text;
}

/** @param {string} url */
function assertGemUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`gem: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`gem: URL must use HTTPS: ${url}`);
  if (parsed.username || parsed.password || parsed.port) {
    throw new Error(`gem: URL must not specify credentials or a custom port: ${url}`);
  }
  if (!ALLOWED_GEM_HOSTS.has(parsed.hostname))
    throw new Error(`gem: untrusted hostname "${parsed.hostname}" — must be one of: ${[...ALLOWED_GEM_HOSTS].join(', ')}`);
  return url;
}

/** Resolve an explicitly pinned URL for Gem's documented REST job-board API. */
function resolveRestApiUrl(entry) {
  const raw = typeof entry?.api === 'string' ? entry.api.trim() : '';
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.gem.com') return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  if (!/^\/job_board\/v0\/[^/?#]+\/job_posts\/?$/.test(parsed.pathname)) return null;
  return parsed;
}

/** @param {import('./_types.js').PortalEntry} entry */
function resolveBoardId(entry) {
  const raw = typeof entry?.careers_url === 'string' ? entry.careers_url.trim() : '';
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'jobs.gem.com') return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  const match = parsed.pathname.match(/^\/([^/?#]+)/);
  return match ? match[1] : null;
}

// Canonical REST posting shape is exactly `/{vanity_path}/{id}` (see the
// confirmed live example `jobs.gem.com/gem/4965519002`). Without this, any
// HTTPS jobs.gem.com URL — including non-posting pages like `/login` — is
// accepted as a job. The id segment isn't always numeric: the public Gem
// REST board also returns opaque, nonnumeric canonical ids, so this only
// requires exactly two nonempty path segments rather than a digit-only id.
const GEM_POSTING_PATH_RE = /^\/[^/?#]+\/[^/?#]+\/?$/;

/**
 * Whole-word, case-insensitive containment (same check as ashby's, breezy's
 * and recruitee's containsWholeWord).
 * @param {string} text
 * @param {string} word
 */


/**
 * Location name plus the country behind `isoCountry` when the name doesn't
 * already say it. Gem sends the country only as an ISO code ("USA", "GBR"),
 * which location_filter can't match, so "London" or "Remote, US" never showed
 * the country a block/allow list names — the same gap fixed for ashby,
 * breezy and recruitee.
 * @param {any} loc
 */
function formatLocation(loc) {
  const parts = [];
  let place = typeof loc?.name === 'string' ? loc.name.trim() : '';
  const country = countryNameFromIso(loc?.isoCountry);
  if (country && !containsWholeWord(place, country)) place = place ? `${place}, ${country}` : country;
  if (place) parts.push(place);
  if (loc?.isRemote) parts.push('Remote');
  return parts.join(' · ');
}

/**
 * Work model from Gem's location type: GraphQL job.locationType is REMOTE /
 * HYBRID / IN_OFFICE and the REST board's location_type is remote / hybrid /
 * in_office. Anything else falls through to the shared label normalizer.
 * @param {unknown} value
 * @returns {'remote' | 'hybrid' | 'onsite' | undefined}
 */
function workplaceFromGemType(value) {
  if (typeof value !== 'string') return undefined;
  const folded = Array.from(value.trim().toLowerCase()).filter((c) => c >= 'a' && c <= 'z').join('');
  if (folded === 'remote') return 'remote';
  if (folded === 'hybrid') return 'hybrid';
  if (folded === 'inoffice' || folded === 'onsite' || folded === 'inperson') return 'onsite';
  return normalizeWorkplaceType(value);
}

/** @type {Provider} */
export default {
  id: 'gem',

  detect(entry) {
    const restApiUrl = resolveRestApiUrl(entry);
    if (restApiUrl) return { url: restApiUrl.href };
    const boardId = resolveBoardId(entry);
    return boardId ? { url: `${GEM_API_URL}?board=${boardId}` } : null;
  },

  async fetch(entry, ctx) {
    // Gem documents this unauthenticated REST surface for custom career pages.
    // Keep the existing GraphQL path for jobs.gem.com SPA boards, while
    // allowing operators to pin a verified REST URL from a captured page.
    const restApiUrl = resolveRestApiUrl(entry);
    if (restApiUrl) {
      assertGemUrl(restApiUrl.href);
      const json = /** @type {any} */ (await ctx.fetchJson(restApiUrl.href, { redirect: 'error' }));
      return parseRestResponse(json, entry?.name);
    }
    const boardId = resolveBoardId(entry);
    if (!boardId) throw new Error(`gem: cannot derive board id for ${entry?.name}`);
    assertGemUrl(GEM_API_URL);

    const body = JSON.stringify([
      { operationName: 'JobBoardList', variables: { boardId }, query: JOB_BOARD_LIST_QUERY },
    ]);
    // redirect:'error' prevents SSRF via server-side redirects; combined with
    // assertGemUrl above it guarantees the final hostname stays in the allowlist.
    const json = /** @type {any} */ (await ctx.fetchJson(GEM_API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', batch: 'true' },
      body,
      redirect: 'error',
    }));

    const listResult = json?.[0];
    if (Array.isArray(listResult?.errors) && listResult.errors.length > 0) {
      throw new Error(`gem: JobBoardList failed: ${listResult.errors[0]?.message || 'unknown GraphQL error'}`);
    }
    const postings = listResult?.data?.oatsExternalJobPostings?.jobPostings;
    if (!Array.isArray(postings)) return [];

    const validPostings = [];
    for (const p of postings) {
      if (!p || typeof p !== 'object') continue;
      const extId = typeof p.extId === 'string'
        ? p.extId.trim()
        : (typeof p.extId === 'number' && Number.isFinite(p.extId) ? String(p.extId) : '');
      const title = typeof p.title === 'string' ? p.title.trim() : '';
      const encodedExtId = extId ? safeEncodeURIComponent(extId) : null;
      if (!extId || !encodedExtId || !title) continue;
      validPostings.push({ posting: p, extId, encodedExtId, title });
    }

    // Enrichment, not core data — postedAt/description matter but their
    // absence shouldn't fail the whole board. One extra batched POST (one
    // ExternalJobPostingQuery op per job) rather than N round-trips.
    const postedAtByExtId = new Map();
    const descriptionByExtId = new Map();
    if (validPostings.length > 0) {
      try {
        const detailBody = JSON.stringify(
          validPostings.map(({ extId }) => ({
            operationName: 'ExternalJobPostingQuery',
            variables: { boardId, extId },
            query: JOB_DETAIL_QUERY,
          }))
        );
        const detailJson = /** @type {any} */ (await ctx.fetchJson(GEM_API_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', batch: 'true' },
          body: detailBody,
          redirect: 'error',
        }));
        if (Array.isArray(detailJson)) {
          for (const detailItem of detailJson) {
            const posting = detailItem?.data?.oatsExternalJobPosting;
            const detailId = typeof posting?.extId === 'string'
              ? posting.extId.trim()
              : (typeof posting?.extId === 'number' && Number.isFinite(posting.extId) ? String(posting.extId) : '');
            if (detailId) {
              postedAtByExtId.set(detailId, toEpochMsFromSeconds(posting.firstPublishedTsSec));
              descriptionByExtId.set(detailId, buildJobDescriptionText(posting));
            }
          }
        }
      } catch {
        // Listing still stands without dates/description — recency filtering
        // and content_filter just won't apply to this board.
      }
    }

    return validPostings.map(({ posting: p, extId, encodedExtId, title }) => ({
      title,
      url: `https://jobs.gem.com/${boardId}/${encodedExtId}`,
      company: entry?.name,
      location: Array.isArray(p.locations) ? [...new Set(p.locations.map(formatLocation).filter(Boolean))].join(' · ') : '',
      ...workplaceField(workplaceFromGemType(p.job?.locationType)),
description: descriptionByExtId.get(extId) || '',
      postedAt: postedAtByExtId.get(extId),
    }));
  },
};

/**
 * Extract the row array from Gem's documented GET response. The endpoint has
 * appeared both as a bare array and wrapped in `job_posts`; accepting both
 * keeps the provider tolerant. `[]`/`{}`/`null` are legitimately contentless
 * (an empty board), so they resolve to no rows — but any OTHER nonempty
 * object shape is undocumented and gets rejected loudly rather than silently
 * read as "zero jobs," which would make a changed Gem response look like an
 * empty board and drop every posting without a trace.
 * @param {any} json
 */
function extractRestRows(json) {
  if (Array.isArray(json)) return json;
  if (json === null || json === undefined) return [];
  if (typeof json === 'object') {
    if (Array.isArray(json.job_posts)) return json.job_posts;
    if (Object.keys(json).length === 0) return [];
    throw new Error(
      `gem: unsupported REST response envelope — expected an array or {job_posts: [...]}, got an object with keys: ${Object.keys(json).join(', ')}`
    );
  }
  throw new Error(`gem: unsupported REST response envelope — expected an array or {job_posts: [...]}, got ${typeof json}`);
}

/**
 * Parse Gem's documented GET response.
 * @param {any} json
 * @param {string} companyName
 */
export function parseRestResponse(json, companyName) {
  const rows = extractRestRows(json);
  return rows.filter(j => j && typeof j.title === 'string' && j.title.trim() && typeof j.absolute_url === 'string')
    .map(j => {
      let url;
      try {
        const parsed = new URL(j.absolute_url);
        if (parsed.protocol !== 'https:' || parsed.hostname !== 'jobs.gem.com'
            || parsed.username || parsed.password || parsed.port
            || !GEM_POSTING_PATH_RE.test(parsed.pathname)) return null;
        url = parsed.href;
      } catch {
        return null;
      }
      const description = typeof j.content_plain === 'string' && j.content_plain.trim()
        ? j.content_plain.trim()
        : htmlToText(j.content);
      const postedAt = toEpochMs(j.first_published_at);
      return {
        title: j.title.trim(),
        url,
        company: companyName,
        location: formatLocation(j.location),
        ...workplaceField(workplaceFromGemType(j.location_type)),
        ...(description ? { description } : {}),
        ...(postedAt ? { postedAt } : {}),
      };
    }).filter(Boolean);
}
