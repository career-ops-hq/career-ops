// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// LaraJobs provider: the jobs employers post on https://larajobs.com (Laravel /
// PHP). Wire in via a `job_boards:` entry with `provider: larajobs`.
//
// The site was rebuilt in November 2026 (#8307). `/feed`, the RSS feed this
// provider read, now answers 404, and the board became two lists under one
// roof. Measured 2026-12-02, the home page showed 2,520 jobs:
//   - "Posted on LaraJobs", 7 jobs: ads employers place on the board. This is
//     what the old feed carried. An ad moved over from the old site kept its
//     number (`/job/3955` became `/jobs/v3-3955-{slug}/apply`); an ad posted
//     since gets a 26-character id instead (`/jobs/{slug}-{id}/apply`). Both
//     were on the board on 2026-12-18; by 2026-12-23 every v3 ad had closed.
//   - "From other job boards", 2,513 jobs: postings collected from Indeed,
//     LinkedIn, Built In, SEEK and others.
// Only the first list is this source's own. The second is cross-source
// aggregation, which Source Indexing Policy rule 5 keeps in core, so it is not
// read (jobindex.mjs draws the same line).
//
// WHY THE HOME PAGE AND NOT /rss. The new feed mixes both lists, 50 items a
// page, and has no filter for the first. It has no location either, and labels
// the board's own ads "Source: Other board". The home page is server-rendered
// with Inertia, which puts the page's data in one JSON <script>, the two lists
// apart under `props.groups.direct` and `props.groups.imported`. One request
// returns every ad with its company, location and date.
//
// ONE AD, ONE LISTING. An ad's id is its company and title as a slug, then a
// 26-character ULID ("mailerlite-engineering-manager-01m90yrgy8dk6hyjydk6zfmzq1"),
// and its apply link is built from that id. So an employer who edits the title
// changes the link too, and the scanner, which knows a posting by its URL, would
// take the ad for a new one. The ULID is the part that stays: it is the ad's
// `listingIdentity`, which the scanner reads next to the URL. An ad moved over
// from the old site ("v3-3955-...") has no ULID and is known by its URL alone.
//
// A job's URL is its `applyUrl`, which redirects to the employer's own
// application page (the payload does not carry that address). Some ads also
// have a `detailsUrl` page on the board, but not all (2 of 3 on 2026-12-23), so
// it is not used. Pay is free text ("$180,000-$250,000 + bonus"), so no
// `salary` is set.

import { employmentTypeField } from './_employment-type.mjs';
import { isWorkModelOnly } from './greenhouse.mjs';
import { workplaceField } from './_workplace-type.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const BOARD_URL = 'https://larajobs.com/';

// `[^<>]` rather than `[^>]` keeps the match linear on a page of unclosed tags.
const PAGE_DATA_RE = /<script\b[^<>]*\bdata-page=[^<>]*>([\s\S]*?)<\/script>/i;

/** @param {unknown} value */
function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

// Resolve an ad's link and keep it only when it stays on the board over HTTPS.
/** @param {unknown} value */
function cleanUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value.trim(), BOARD_URL);
    return url.origin === new URL(BOARD_URL).origin ? url.href : '';
  } catch {
    return '';
  }
}

// The ULID that ends an ad's id: 26 characters of Crockford base 32, which has
// no i, l, o or u. Read from the payload's `id`, never from a URL, and kept
// as given.
const AD_ULID_RE = /-([0-9a-hjkmnp-tv-z]{26})$/;

/** @param {unknown} id */
function listingIdentityField(id) {
  const ulid = typeof id === 'string' ? id.match(AD_ULID_RE)?.[1] : undefined;
  return ulid ? { listingIdentity: { ats_provider: 'larajobs', board_slug: 'larajobs', posting_id: ulid } } : {};
}

/** @param {any} row */
function normalizeRow(row) {
  const title = cleanText(row?.title);
  const company = cleanText(row?.company);
  const url = cleanUrl(row?.applyUrl);
  // Rule 1: a listing must name its employer.
  if (!title || !company || !url) return null;

  const places = [...new Set((Array.isArray(row.locations) ? row.locations : [])
    .map((/** @type {any} */ l) => cleanText(l?.label))
    .filter(Boolean))];
  // Job.locations holds places only: a bare "Remote" label stays in `location`.
  const locations = places.filter((p) => !isWorkModelOnly(p));
  const workplaces = Array.isArray(row.workplaces) ? row.workplaces : [];
  // The work model is a separate field, and location_filter reads `location`.
  if (workplaces.includes('Remote') && !places.some((/** @type {string} */ p) => /remote/i.test(p))) places.push('Remote');

  const postedAt = Date.parse(row.postedOn);
  return {
    title,
    company,
    location: places.join(' · '),
    ...(locations.length > 0 ? { locations } : {}),
    url,
    ...listingIdentityField(row.id),
    // An ad open to several work models has no single workplaceType.
    ...(workplaces.length === 1 ? workplaceField(workplaces[0]) : {}),
    ...employmentTypeField(row.employment),
    ...(Number.isNaN(postedAt) ? {} : { postedAt }),
  };
}

/**
 * Parse the ads employers posted on LaraJobs out of its home page. Exported for
 * unit tests. An empty list is an empty board; a page without the list throws,
 * as does one whose rows are all unreadable. A list with some unreadable rows
 * returns the rest, marked partial, as does a list that runs to a second page.
 *
 * @param {string} html
 * @returns {Array<{title: string, url: string, company: string, location: string, locations?: string[], postedAt?: number, listingIdentity?: {ats_provider: string, board_slug: string, posting_id: string}}>}
 */
export function parseLarajobsPage(html) {
  const raw = String(html ?? '').match(PAGE_DATA_RE)?.[1];
  if (!raw) throw new Error('larajobs: the home page carries no data-page JSON (structure changed?)');
  let page;
  try {
    page = JSON.parse(raw);
  } catch (err) {
    throw new Error(`larajobs: failed to parse the home page's data-page JSON: ${/** @type {Error} */ (err).message}`);
  }
  const direct = page?.props?.groups?.direct;
  if (!Array.isArray(direct?.data)) {
    throw new Error('larajobs: the home page data has no props.groups.direct.data list (structure changed?)');
  }

  const jobs = direct.data.map(normalizeRow).filter(Boolean);
  if (direct.data.length > 0 && jobs.length === 0) {
    throw new Error(`larajobs: ${direct.data.length} posted job(s) but none readable (row shape changed?)`);
  }
  // Two ways the read falls short, and a read can fall short both ways. A row
  // left out is an ad the scan never saw, so `fetched` counts the ads
  // understood. The board had 7 ads on one page when measured, and no second
  // page to learn the paging from: if it ever grows one, say that too. `total`
  // is the board's own count, or the page's rows when the page is the whole
  // list; a next page with no larger count leaves it unknown.
  const unreadable = jobs.length < direct.data.length;
  const paged = Boolean(direct.nextUrl) || direct.total > direct.data.length;
  if (unreadable || paged) {
    const reason = [paged && 'first-page-only', unreadable && 'unreadable-rows'].filter(Boolean).join('+');
    const total = direct.total > direct.data.length ? direct.total : (paged ? undefined : direct.data.length);
    markTruncated(jobs, reason, { fetched: jobs.length, ...(total === undefined ? {} : { total }) });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'larajobs',

  detect(entry) {
    return entry?.provider === 'larajobs' ? { url: BOARD_URL } : null;
  },

  async fetch(_entry, ctx) {
    // redirect:'error' keeps the request on larajobs.com.
    return parseLarajobsPage(await ctx.fetchText(BOARD_URL, { redirect: 'error' }));
  },
};
