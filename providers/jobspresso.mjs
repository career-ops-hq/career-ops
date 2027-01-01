// @ts-check
import { parseWpJobFeedItems, wpJobFeedItems } from './_wp-job-feed.mjs';
/** @typedef {import('./_types.js').Provider} Provider */

// Jobspresso provider - public WordPress jobs feed
// (https://jobspresso.co/feed/job_feed/). The feed is public, no-auth,
// and XML, so it is parsed in-process with the same tiny tag extractor
// approach as providers/personio.mjs rather than adding an XML dependency.
// The item parsing is shared with providers/wp-job-manager.mjs, the generic
// provider for any board on the same plugin (providers/_wp-job-feed.mjs).
//
// Wire in via a `job_boards:` entry with `provider: jobspresso`.
//
// robots.txt (Source Indexing Policy rule 6): rule 6 changed in #6691 so
// robots.txt is no longer a gate for providers (#6694). The feed returns 10
// items by default; `posts_per_page` raises that to 100 per request.

const BASE_FEED_URL = 'https://jobspresso.co/feed/job_feed/';
const DEFAULT_POSTS_PER_PAGE = 100;
const MAX_POSTS_PER_PAGE = 100;
const TRUSTED_HOST = 'jobspresso.co';

/** @param {any} [entry] */
export function buildFeedUrl(entry) {
  const custom = entry?.posts_per_page;
  const count = Number.isInteger(custom) && custom > 0
    ? Math.min(custom, MAX_POSTS_PER_PAGE)
    : DEFAULT_POSTS_PER_PAGE;
  return `${BASE_FEED_URL}?posts_per_page=${count}`;
}

const DEFAULT_FEED_URL = buildFeedUrl();

/** @param {string} url */
function assertJobspressoUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`jobspresso: invalid URL: ${url}`);
  }
  if (parsed.protocol !== "https:")
    throw new Error(`jobspresso: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(
      `jobspresso: untrusted hostname "${parsed.hostname}" - must be ${TRUSTED_HOST}`,
    );
  }
  return url;
}

/** @type {Provider} */
export default {
  id: "jobspresso",

  detect(entry) {
    return entry?.provider === "jobspresso" ? { url: buildFeedUrl(entry) } : null;
  },

  async fetch(entry, ctx) {
    const feedUrl = assertJobspressoUrl(buildFeedUrl(entry));
    // redirect:'error' prevents SSRF via server-side redirects; combined with
    // assertJobspressoUrl above it keeps the request pinned to jobspresso.co.
    const text = await ctx.fetchText(feedUrl, { redirect: "error" });
    return parseJobspressoFeed(text);
  },
};

/** Validate a feed URL: https + jobspresso.co (or subdomain) only, else ''. */
function cleanUrl(value) {
  if (!value) return "";
  const trimmed = value.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const trusted = host === TRUSTED_HOST || host.endsWith(`.${TRUSTED_HOST}`);
    return parsed.protocol === "https:" && trusted ? parsed.href : "";
  } catch {
    return "";
  }
}

/**
 * Parse Jobspresso's public WordPress jobs feed.
 *
 * Shape:
 * <rss><channel><item>...</item></channel></rss>
 *
 * Each item contains:
 * - title
 * - link
 * - pubDate
 * - job_listing:company
 * - job_listing:location
 * - content:encoded (the full post, which becomes `description`)
 *
 * The RSS link is used as the dedup key.
 * @param {string} xml - raw RSS feed body
 * @returns {Array<{title: string, url: string, company: string, location: string, isRemote: true, workplaceType: 'remote', postedAt?: number, description?: string}>}
 */
export function parseJobspressoFeed(xml) {
  if (typeof xml !== 'string') return [];
  // Jobspresso lists only remote jobs, and job_listing:location names where a
  // candidate may live ("Europe", "Worldwide", "United States"), with no Remote
  // word. Without isRemote, workplace_policy reads it as an office location,
  // and without workplaceType a workplace_filter with include_unknown:false
  // drops every row as unknown.
  return parseWpJobFeedItems(wpJobFeedItems(xml), cleanUrl).map((job) => ({ ...job, isRemote: true, workplaceType: 'remote' }));
}
