// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { coerceId, identityId } from './_ids.mjs';

// Atlassian provider — Atlassian runs a custom careers site (iCIMS-backed).
// The postings are spread over several iCIMS portals, and those portals answer
// a scanner with an AWS WAF CAPTCHA page, so the shared icims provider cannot
// read them. The jobs list page on www.atlassian.com combines all portals. It
// is rendered on the server and embeds every open posting in one JSON blob:
//   GET https://www.atlassian.com/company/careers/all-jobs
//   window._uniformPreloadedComposition={...}
// Somewhere in that composition tree is a component with
// `type: "careersGallery"`; its `parameters.data.value` is an array of
// `{ sys, fields }` items, and `fields` carries id, title, category, a messy
// locations[] array and applyUrl (the iCIMS application form). One request
// returns the full board, so there is no pagination to handle.
//
// The row keeps the site's own posting page,
// https://www.atlassian.com/company/careers/details/<id>. It renders the JD on
// the server, so a JD fetch can read it. It does not show whether the posting
// is still open: a posting that is no longer in the list can still answer 200
// with the full page and its Apply button. So liveness-api.mjs checks such a
// URL against the jobs list (classifyAtlassianBoard). applyUrl is the fallback.
//
// Wire up with `provider: atlassian` in portals.yml (careers_url is only used
// for the human-facing link). detect() also claims any www.atlassian.com
// careers URL so auto-detection works without the explicit field.

export const BOARD_URL = 'https://www.atlassian.com/company/careers/all-jobs';
const DETAILS_URL = 'https://www.atlassian.com/company/careers/details/';
const ALLOWED_HOST = 'www.atlassian.com';
const COMPOSITION_MARKER = '_uniformPreloadedComposition=';
const GALLERY_TYPE = 'careersGallery';

/** @param {string} url */
function assertAtlassianUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`atlassian: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`atlassian: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== ALLOWED_HOST)
    throw new Error(`atlassian: untrusted hostname "${parsed.hostname}" — must be ${ALLOWED_HOST}`);
  return url;
}

/**
 * The JSON object that starts at `text[start]` (a `{`), string-aware.
 * Returns undefined when the object is not terminated.
 * @param {string} text
 * @param {number} start
 * @returns {string|undefined}
 */
function objectSourceAt(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return undefined;
}

/**
 * The first `careersGallery` component in the composition tree, depth-first.
 * @param {unknown} root
 * @returns {any}
 */
function findGallery(root) {
  /** @type {unknown[]} */
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (!Array.isArray(node) && /** @type {any} */ (node).type === GALLERY_TYPE) return node;
    const children = Array.isArray(node) ? node : Object.values(node);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return null;
}

/**
 * The listing items embedded in the jobs page. Throws when the page has no
 * composition, no careersGallery component, or no array in it: each of those
 * is a markup change, not an empty board. An empty array is an empty board.
 * @param {string} html
 * @returns {unknown[]}
 */
export function parseListings(html) {
  const text = typeof html === 'string' ? html : '';
  const marker = text.indexOf(COMPOSITION_MARKER);
  if (marker < 0) {
    throw new Error(`atlassian: ${BOARD_URL} carried no ${COMPOSITION_MARKER.slice(0, -1)} (page structure changed?)`);
  }
  const start = marker + COMPOSITION_MARKER.length;
  const source = text[start] === '{' ? objectSourceAt(text, start) : undefined;
  let composition;
  try {
    if (source === undefined) throw new Error('not a terminated object');
    composition = JSON.parse(source);
  } catch (err) {
    throw new Error(`atlassian: the page composition did not parse as JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const gallery = findGallery(composition);
  if (!gallery) throw new Error(`atlassian: the page composition has no ${GALLERY_TYPE} component (page structure changed?)`);
  const value = gallery.parameters?.data?.value;
  if (!Array.isArray(value)) {
    throw new Error(`atlassian: the ${GALLERY_TYPE} component carried no listing array — got ${value === null ? 'null' : typeof value}`);
  }
  return value;
}

// Collapse the listing's whitespace-heavy location strings (e.g.
// "San Francisco - United States -   San Francisco, California 94104 United States")
// into a single line, joining multi-location postings with "; " so the
// scanner's substring location filter still matches city/country tokens.
/** @param {any} job */
function formatLocation(job) {
  const locs = Array.isArray(job.locations) ? job.locations : [];
  return locs.map(l => String(l).replace(/\s+/g, ' ').trim()).filter(Boolean).join('; ');
}

// The posting link the row keeps: the site's own posting page for a numeric
// id, else the iCIMS apply form. Only an absolute http(s) URL string
// qualifies, so a relative path, a non-string or a javascript: link from the
// listing is dropped rather than copied into Job.url.
/** @param {any} job @param {string|undefined} id @returns {string|null} */
function postingUrl(job, id) {
  if (id && /^\d+$/.test(id)) return `${DETAILS_URL}${id}`;
  const raw = job.applyUrl;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password) return raw.trim();
  } catch {
    // relative or malformed
  }
  return null;
}

/** @type {Provider} */
export default {
  id: 'atlassian',

  detect(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const url = entry.careers_url;
    if (typeof url !== 'string') return null;
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && host === ALLOWED_HOST && /careers/i.test(parsed.pathname)) {
        return { url: BOARD_URL };
      }
    } catch {
      // not a URL — fall through
    }
    return null;
  },

  async fetch(entry, ctx) {
    assertAtlassianUrl(BOARD_URL);
    // redirect:'error' blocks SSRF via server-side redirects; with the host
    // assertion above the final host is guaranteed to stay www.atlassian.com.
    const html = await ctx.fetchText(BOARD_URL, { redirect: 'error' });
    /** @type {import('./_types.js').Job[]} */
    const out = [];
    for (const item of parseListings(html)) {
      // Null, primitive and malformed items are skipped, never the board.
      const j = item && typeof item === 'object' ? /** @type {any} */ (item).fields : null;
      if (!j || typeof j !== 'object') continue;
      const title = typeof j.title === 'string' ? j.title.trim() : '';
      const externalId = coerceId(j.id);
      const url = postingUrl(j, externalId);
      if (!title || !url) continue;
      const postingId = identityId(j.id);
      out.push({
        title,
        url,
        company: entry?.name || 'Atlassian',
        location: formatLocation(j),
        // No postedAt: the listing carries no publication date (Job.postedAt
        // is the schema.org datePosted, and scan.mjs's max-age filter treats
        // it as one). An absent date means "unknown", never "stale" — same
        // call as successfactors.mjs.
        ...(externalId ? { externalId } : {}),
        ...(postingId ? { listingIdentity: { ats_provider: 'atlassian', board_slug: 'atlassian', posting_id: postingId } } : {}),
      });
    }
    return out;
  },
};
