// @ts-check
// A posting page's own date: the JSON-LD JobPosting `datePosted`. Shared by the
// providers whose list carries no date and by backfill-posted-dates.mjs.

import { flattenJsonLd, isJobPosting } from './_json-ld.mjs';
import { postedDateMs } from './_posted-date.mjs';

/**
 * Every JSON-LD node of a page, flattened out of arrays and `@graph` documents.
 * @param {string} html
 * @returns {any[]}
 */
export function jsonLdNodes(html) {
  const nodes = [];
  // `type` need not be the first attribute: a CSP nonce can precede it.
  for (const [, raw] of String(html ?? '').matchAll(/<script\b[^>]*(?<![\w-])type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(raw); } catch { continue; }
    nodes.push(...flattenJsonLd(data));
  }
  return nodes;
}

/**
 * Epoch ms of the page's JobPosting `datePosted`, or undefined. Reads only a
 * JobPosting node, never `dateModified` or any other date. A day named at a
 * midnight east of UTC is that day's UTC midnight (postedDateMs).
 * @param {string} html
 * @returns {number|undefined}
 */
export function postedAtFromJsonLd(html) {
  const node = jsonLdNodes(html).find((n) => isJobPosting(n) && n.datePosted);
  if (!node) return undefined;
  const ms = postedDateMs(String(node.datePosted));
  return Number.isNaN(ms) ? undefined : ms;
}
