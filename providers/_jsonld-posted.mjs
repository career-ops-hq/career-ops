// @ts-check
// A posting page's own date: the JSON-LD JobPosting `datePosted`. Shared by the
// providers whose list carries no date and by backfill-posted-dates.mjs.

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
    if (Array.isArray(data)) nodes.push(...data);
    else if (Array.isArray(data?.['@graph'])) nodes.push(...data['@graph']);
    else nodes.push(data);
  }
  return nodes;
}

const isJobPosting = (node) => {
  const t = node?.['@type'];
  return t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'));
};

/**
 * Epoch ms of the page's JobPosting `datePosted`, or undefined. Never reads
 * `dateModified` or any other date.
 * @param {string} html
 * @returns {number|undefined}
 */
export function postedAtFromJsonLd(html) {
  const nodes = jsonLdNodes(html).filter((n) => n && typeof n === 'object' && n.datePosted);
  const node = nodes.find(isJobPosting) ?? nodes[0];
  if (!node) return undefined;
  const ms = Date.parse(String(node.datePosted));
  return Number.isNaN(ms) ? undefined : ms;
}
