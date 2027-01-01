// The `[api]` ring entry the bug reporter records for a failed /api/* call
// (logbuf.ts wraps window.fetch and calls this). Plain .mjs so node --test can
// load it without a build, like scrub.mjs.
//
// Format (FORMAT.md, v2): `[api] <METHOD> <pathname> → <status>`. The method
// is there because one route can fail for unrelated reasons per verb: a GET
// and a POST to /api/cv-studio/N both answer 422 for different bugs (#7409).
// Pathname only: a query string can carry a company name, and a body is never
// read.

/**
 * The HTTP method fetch will use: `init.method` wins over a Request's own
 * method, as in fetch itself; GET when neither names one.
 * @param {unknown} input
 * @param {{ method?: string } | undefined} init
 * @returns {string}
 */
export function requestMethod(input, init) {
  const fromInit = init && typeof init.method === "string" ? init.method : "";
  const fromRequest =
    input && typeof input === "object" && "method" in input && typeof input.method === "string" ? input.method : "";
  const raw = fromInit || fromRequest || "GET";
  // A method is an HTTP token (RFC 9110 §5.6.2: one or more tchar); anything
  // else is not worth putting in a report. Checked before upper-casing, which
  // turns some non-ASCII letters into ASCII ones (ß → SS, ſ → S).
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(raw)) return "?";
  const method = raw.toUpperCase();
  // push() cuts the whole line, so a long method would push the pathname and
  // status out of it: show its start and mark the cut instead.
  return method.length > MAX_METHOD ? `${method.slice(0, MAX_METHOD)}…` : method;
}

/** Longest method shown in full; a longer one is cut and ends in `…`. */
export const MAX_METHOD = 32;

/**
 * The ring entry for a failed API call, or null when the call is not one to
 * record (not under /api/, succeeded, or an unparseable URL).
 * @param {unknown} input  fetch's first argument: a string, URL or Request
 * @param {{ method?: string } | undefined} init  fetch's second argument
 * @param {{ ok: boolean, status: number }} res
 * @param {string} origin  base for a relative URL (location.origin)
 * @returns {string | null}
 */
export function apiFailureLine(input, init, res, origin) {
  if (res.ok) return null;
  let pathname;
  try {
    const href =
      input && typeof input === "object" && "url" in input && typeof input.url === "string" ? input.url : String(input);
    pathname = new URL(href, origin).pathname;
  } catch {
    return null;
  }
  if (!pathname.startsWith("/api/")) return null;
  return `[api] ${requestMethod(input, init)} ${pathname} → ${res.status}`;
}
