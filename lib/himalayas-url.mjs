/** The identity of one original Himalayas posting, read from its URL alone.
 * No I/O and no imports, so url-key.mjs (and every provider through
 * providers/_http.mjs) can use it without loading himalayas-posting.mjs, its
 * CLI entry and node:fs/promises (#8906). himalayas-posting.mjs re-exports it.
 */
const TRACKING = /^utm_[a-z_]+$/;

export function resolveHimalayasPosting(originalUrl) {
  if (typeof originalUrl !== 'string' || originalUrl.length > 8192 || originalUrl.trim() !== originalUrl
      || /[\\\u0000- ]/.test(originalUrl) || /\/\.{1,2}(?:\/|[?#]|$)/.test(originalUrl)) return null;
  let url;
  try { url = new URL(originalUrl); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'himalayas.app' || url.port || url.username || url.password) return null;
  const match = url.pathname.match(/^\/companies\/([a-z0-9][a-z0-9-]{0,255})\/jobs\/([a-z0-9][a-z0-9-]{0,255})\/?$/);
  if (!match || [...url.searchParams.keys()].some(key => !TRACKING.test(key))) return null;
  const guid = `https://himalayas.app/companies/${match[1]}/jobs/${match[2]}`;
  return { originalUrl, companySlug: match[1], jobSlug: match[2], guid, apiUrl: guid.replace('https://himalayas.app/', 'https://himalayas.app/jobs/api/') };
}
