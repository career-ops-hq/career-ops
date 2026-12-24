// What the inbox calls a posting. A row added from a pasted URL (#8752) has no
// company or role: nothing was fetched to read them from. Instead of " · ",
// such a row is named by its URL's host and path, plus any posting-id query
// param (an Indeed `jk`, a Greenhouse `gh_jid`), which tells two postings on
// the same board apart. Only an exact list of posting-id keys with a short
// opaque value is shown, so tracking params and params like `email` or
// `token` never reach the screen; no scheme, "www." or login either, and a
// fragment only when it is a recognized posting route. The value of an id key
// is shown as it is: it names the posting. Kept as plain .mjs so `node --test`
// can import it.

// Keys that name a posting rather than a visit: `jk`, `vjk`, `gh_jid`, `id`,
// `jobId`, `job_id`, `req`, `reqId`, `postingId`. An exact list, so
// `tracking_id` or `session_id` never pass for one. Microsoft's `pid` and a
// Greenhouse embed `token` follow url-key.mjs's board rules (boardId below).
const POSTING_ID_KEY = /^(v?jk|gh_jid|j?id|job_?id|req(_?id)?|posting_?id)$/i;
const OPAQUE_VALUE = /^[A-Za-z0-9_-]{1,40}$/;
const MICROSOFT_CAREERS = "apply.careers.microsoft.com";
const NUMERIC_ID = /^\d{1,20}$/;
// Greenhouse's embedded application form names the posting by a numeric
// `token`, on its board hosts and that one path only (as url-key.mjs reads it),
// so a `token` anywhere else stays hidden.
const GREENHOUSE_BOARD_HOSTS = new Set([
  "boards.greenhouse.io",
  "boards.eu.greenhouse.io",
  "job-boards.greenhouse.io",
  "job-boards.eu.greenhouse.io",
  "boards-api.greenhouse.io",
]);
const isPostingId = (k, v) =>
  (POSTING_ID_KEY.test(k) && OPAQUE_VALUE.test(v)) ||
  (k === "AppliTrackJobId" && NUMERIC_ID.test(v));
// The two board rules read a URL the way url-key.mjs does: the folded host
// before "www." is dropped, the raw path, and the first value of the key.
// Microsoft's pid counts on `/careers` only; on `/careers/job/{id}` the path
// already names the posting. A Greenhouse embed `token` counts unless a
// numeric `gh_jid` names a different posting.
const MICROSOFT_CAREERS_PATH = /^\/careers(?:\/job\/(\d+))?\/?$/i;
const GREENHOUSE_EMBED_PATH = /^\/embed\/job_app\/?$/;
const boardId = (hostname, rawPath, params) => {
  if (hostname === MICROSOFT_CAREERS) {
    const match = MICROSOFT_CAREERS_PATH.exec(rawPath);
    const pid = params.get("pid");
    if (match && !match[1] && pid && NUMERIC_ID.test(pid)) return ["pid", pid];
  }
  if (GREENHOUSE_BOARD_HOSTS.has(hostname) && GREENHOUSE_EMBED_PATH.test(rawPath)) {
    const token = params.get("token");
    const jid = params.get("gh_jid");
    const conflict = jid && /^\d+$/.test(jid) && jid !== token;
    if (token && NUMERIC_ID.test(token) && !conflict) return ["token", token];
  }
  return null;
};
// One trailing dot names the same host (url-key.mjs folds it the same way);
// two are left alone.
const foldHostname = (h) => (h.length > 1 && h.endsWith(".") && !h.endsWith("..") ? h.slice(0, -1) : h);
// A single-page board that names the posting in its fragment: `#/job/{id}`,
// `#/jobs/{id}` or `#detail/job/{id}`, with an optional `#!` (the routes
// url-key.mjs recognizes, MokaHR's among them). Any other fragment stays hidden.
const FRAGMENT_POSTING_ROUTE = /^#!?(?:\/|detail\/)jobs?\/([^/?#]+)\/?(?:\?[^#]*)?$/i;
const fragmentId = (hash) => {
  const match = FRAGMENT_POSTING_ROUTE.exec(hash);
  if (!match) return "";
  try {
    const id = decodeURIComponent(match[1]);
    return OPAQUE_VALUE.test(id) ? id : "";
  } catch {
    return "";
  }
};

/**
 * @param {string} url
 * @returns {string} host + path (+ posting id params), or the raw text when it is not a URL
 */
export function urlName(url) {
  try {
    const u = new URL(String(url));
    const hostname = foldHostname(u.hostname);
    const host = hostname.replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    const board = boardId(hostname, u.pathname, u.searchParams);
    let boardShown = false;
    const ids = [...u.searchParams].filter(([k, v]) => {
      if (isPostingId(k, v)) return true;
      if (!board || boardShown || k !== board[0] || v !== board[1]) return false;
      return (boardShown = true);
    });
    const job = fragmentId(u.hash);
    return host + path + (ids.length ? "?" + ids.map(([k, v]) => `${k}=${v}`).join("&") : "") + (job ? `#/job/${job}` : "");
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
