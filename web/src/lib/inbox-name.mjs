// What the inbox calls a posting. A row added from a pasted URL (#8752) has no
// company or role: nothing was fetched to read them from. Instead of " · ",
// such a row is named by its URL's host and path (no scheme, "www." or query,
// so tracking params never show), which tells two postings on the same board
// apart. Kept as plain .mjs so `node --test` can import it.

/**
 * @param {string} url
 * @returns {string} host + path, or the raw text when it is not a URL
 */
export function urlName(url) {
  try {
    const u = new URL(String(url));
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    return host + path;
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
