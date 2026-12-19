// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

import { visibleText } from './_html-to-text.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';

// Infinite Orbits provider — single-company job board for the French in-orbit
// servicing startup (jobs.infiniteorbits.io). No third-party ATS is involved,
// so none of the feed-based providers match.
//
// The board is one server-rendered page, `/jobs`, whose postings sit in
// `<a href="https://jobs.infiniteorbits.io/jobs/<slug>">` anchors. The anchor
// text is the title; when it's missing or generic (view/apply/read), the
// title is rebuilt from the URL slug. One list request per scan, no auth.
//
//   - A page that carries the jobs.infiniteorbits.io host but no `/jobs/` anchors
//     is a markup change → throw, not an empty board.
//   - A page with zero anchors is a genuinely empty board → [].
//
// Stable posting id: the URL slug, surfaced via listingIdentity.
//
// Wiring (a single employer, so it goes under tracked_companies:):
//   - name: Infinite Orbits
//     careers_url: https://jobs.infiniteorbits.io/jobs
//
// fetchDetails is opt-in: with `infiniteorbits.fetchDetails: true` the provider
// reads each posting's detail page for a description, capped at
// `infiniteorbits.detailLimit` requests (default 25).

const LIST_URL = 'https://jobs.infiniteorbits.io/jobs';
const ALLOWED_HOST = 'jobs.infiniteorbits.io';
const DETAIL_PACE_MS = 250;

/**
 * Reject anything that is not an HTTPS URL on the jobs.infiniteorbits.io host.
 * Detail URLs come out of the listing page, i.e. from remote content, so they
 * are validated before being fetched.
 * @param {string} url
 */
export function assertInfiniteOrbitsUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`infiniteorbits: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`infiniteorbits: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== ALLOWED_HOST) {
    throw new Error(`infiniteorbits: untrusted hostname "${parsed.hostname}" — must be ${ALLOWED_HOST}`);
  }
  return url;
}

/** @param {string} slug */
function slugToTitle(slug) {
  let decoded;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    decoded = slug;
  }
  return decoded
    .replace(/–/g, '-')
    .replace(/-/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Parse the Infinite Orbits listing page into postings.
 *
 * Postings are `<a href="https://jobs.infiniteorbits.io/jobs/<slug>">` anchors.
 * The anchor text is the title; a missing/generic title falls back to the slug.
 * A page that carries the host but no anchors is a markup change → throw.
 * Zero anchors reads as an empty board → [].
 *
 * @param {unknown} html
 * @param {string} company
 * @returns {Job[]}
 */
export function parseInfiniteOrbitsListing(html, company) {
  const source = String(html ?? '');
  if (!source.trim()) {
    throw new Error('infiniteorbits: empty job board page');
  }
  if (!/infiniteorbits\.io/i.test(source)) {
    throw new Error('infiniteorbits: page does not look like an Infinite Orbits job board (no infiniteorbits.io marker)');
  }
  if (!/<a[^>]+href=/i.test(source)) {
    throw new Error('infiniteorbits: page has no navigable links — not a real listing page');
  }

  const re = /<a[^>]+href="(https:\/\/jobs\.infiniteorbits\.io\/jobs\/([^"\/]+))"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...source.matchAll(re)];
  if (anchors.length === 0) {
    // Posting-shaped links exist but none matched our regex (unquoted href,
    // relative link, etc.): markup change → throw, not an empty board.
    if (/jobs\.infiniteorbits\.io\/jobs\//i.test(source)) {
      throw new Error('infiniteorbits: /jobs/ links present but none parsed — markup change');
    }
    return [];
  }

  const jobs = [];
  const seen = new Set();
  for (const [, jobUrl, slug, body] of anchors) {
    if (seen.has(jobUrl)) continue;
    seen.add(jobUrl);

    const titleM = body.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
    let title = titleM ? visibleText(titleM[1]) : '';
    if (!title || title.length < 3 || /view|apply|read/i.test(title)) {
      title = slugToTitle(slug);
    }
    if (!title) continue;

    jobs.push({
      title,
      url: jobUrl,
      company,
      location: 'Toulouse, France',
      listingIdentity: { ats_provider: 'infiniteorbits', board_slug: 'infiniteorbits', posting_id: slug },
    });
  }
  return jobs;
}

/** @param {unknown} html */
export function parseInfiniteOrbitsDetail(html) {
  const source = String(html ?? '');
  if (!source.trim()) return '';
  const bodyM =
    source.match(/<div[^>]*class=\"[^\"]*(?:rich-text|description|job-description)[^\"]*\"[^>]*>([\s\S]*?)<\/div>/i) ||
    source.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ||
    source.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  return bodyM ? visibleText(bodyM[1]) : '';
}

/** @param {any} entry */
function parseInfiniteOrbitsConfig(entry) {
  const cfg = (entry && entry.infiniteorbits) || {};
  const n = Number(cfg.detailLimit);
  return {
    fetchDetails: cfg.fetchDetails === true,
    detailLimit: Number.isInteger(n) && n >= 1 && n <= 100 ? n : 25,
  };
}

/** @type {Provider} */
export default {
  id: 'infiniteorbits',

  detect(entry) {
    if (entry?.provider === 'infiniteorbits') return { url: LIST_URL };
    const raw = entry?.careers_url || '';
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && u.hostname === ALLOWED_HOST) return { url: LIST_URL };
    } catch {
      /* not a URL → no match */
    }
    return null;
  },

  async fetch(entry, ctx) {
    const listing = await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error' });
    const jobs = parseInfiniteOrbitsListing(listing, String(entry?.name ?? ''));

    const probing = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0;
    const { fetchDetails, detailLimit } = parseInfiniteOrbitsConfig(entry);
    if (!fetchDetails || probing) return jobs;

    let requests = 0;
    const detailCtx = {
      ...ctx,
      fetchText: async (url, opts) => {
        if (requests >= detailLimit) {
          const err = new Error('infiniteorbits: detail request budget exhausted');
          err.status = 400;
          throw err;
        }
        requests++;
        return ctx.fetchText(url, opts);
      },
    };

    for (const job of jobs) {
      if (requests >= detailLimit) break;
      await sleep(DETAIL_PACE_MS, ctx);
      try {
        const description = parseInfiniteOrbitsDetail(
          await fetchTextWithRetry(detailCtx, assertInfiniteOrbitsUrl(job.url), { redirect: 'error' }),
        );
        if (description) job.description = description;
      } catch {
        // Detail enrichment is best-effort — keep the listing row.
      }
    }

    return jobs;
  },
};

// ctx.sleep is not part of the transport context; pacing uses the shared
// `sleep(ms, ctx)` helper imported from `_http.mjs` above.
