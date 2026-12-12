// What the inbox calls a posting. A row added from a pasted URL (#8752) has no
// company or role: nothing was fetched to read them from. Instead of " · ",
// such a row is named by its URL's host and path, plus any posting-id query
// param (an Indeed `jk`, a Greenhouse `gh_jid`), which tells two postings on
// the same board apart. Only an exact list of posting-id keys with a short
// opaque value is shown, so tracking params and params like `email` or
// `token` never reach the screen; no scheme, "www.", login or fragment
// either. The value of an id key is shown as it is: it names the posting. Kept as plain .mjs so `node --test` can
// import it.

// Keys that name a posting rather than a visit: `jk`, `vjk`, `gh_jid`, `id`,
// `jobId`, `job_id`, `req`, `reqId`, `postingId`, and a numeric `pid` on
// apply.careers.microsoft.com only (the posting id url-key.mjs reads there). An exact list, so
// `tracking_id` or `session_id` never pass for one.
const POSTING_ID_KEY = /^(v?jk|gh_jid|j?id|job_?id|req(_?id)?|posting_?id)$/i;
const OPAQUE_VALUE = /^[A-Za-z0-9_-]{1,40}$/;
const MICROSOFT_CAREERS = "apply.careers.microsoft.com";
const isPostingId = (host, k, v) =>
  (POSTING_ID_KEY.test(k) && OPAQUE_VALUE.test(v)) || (host === MICROSOFT_CAREERS && k === "pid" && /^\d{1,20}$/.test(v));

/**
 * @param {string} url
 * @returns {string} host + path (+ posting id params), or the raw text when it is not a URL
 */
export function urlName(url) {
  try {
    const u = new URL(String(url));
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    const ids = [...u.searchParams].filter(([k, v]) => isPostingId(host, k, v));
    return host + path + (ids.length ? "?" + ids.map(([k, v]) => `${k}=${v}`).join("&") : "");
  } catch {
    return String(url || "");
  }
}

/**
 * The company and role to show for a posting, with the URL standing in when
 * both are empty.
 *
 * @param {{ company?: string, role?: string, url?: string }} job
 * @returns {{ company: string, role: string }}
 */
export function inboxName({ company = "", role = "", url = "" }) {
  if (company.trim() || role.trim()) return { company, role };
  return { company: urlName(url), role: "" };
}
