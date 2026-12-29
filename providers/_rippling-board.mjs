// @ts-check
/**
 * The board slug in an ats.rippling.com URL path.
 *
 * Rippling serves the same board under several paths, all live:
 *   /<slug>/jobs                 the board
 *   /<locale>/<slug>/jobs        the board in one language (en-GB, en-US, ...)
 *   /embed/<slug>/jobs           the board embedded in an employer's careers page
 *   /<locale>/embed/<slug>/jobs  both
 * A locale is read only in the `xx-YY` form Rippling writes, so a real two-letter board
 * id is never skipped. `api` (the board API) and `cdn-cgi` (Cloudflare's own scripts on
 * the host) are never boards.
 */

const SLUG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const LOCALE_RE = /^[a-z]{2}-[A-Z]{2}$/;
const NOT_BOARDS = new Set(['api', 'cdn-cgi', 'embed']);

/**
 * @param {string} pathname  a URL path on ats.rippling.com
 * @returns {string|null}    the board slug, or null when the path names none
 */
export function ripplingBoardSlug(pathname) {
  const segs = String(pathname || '').split('/').filter(Boolean);
  let i = 0;
  if (LOCALE_RE.test(segs[i] || '')) i += 1;
  if ((segs[i] || '').toLowerCase() === 'embed') i += 1;
  const slug = segs[i] || '';
  if (!SLUG_RE.test(slug) || NOT_BOARDS.has(slug.toLowerCase())) return null;
  return slug;
}
