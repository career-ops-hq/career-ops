/**
 * What the proxy does with a request while the data root is refused (#7952).
 *
 * careerOpsRoot() throws UnsafeDataRootError when the data root points inside
 * a Claude Code plugin install copy (#7025). Only /api/run and the CV studio
 * turned that into a message. Every other route let the throw escape and
 * answered 500 with an empty body, and every page rendered Next's error
 * screen, so the sentence naming the variable to fix reached the server log
 * and nowhere else. One check in the proxy covers every route and page,
 * including the ones that only reach the data root through a lib helper.
 *
 * Plain .mjs with no npm deps, so `node:test` imports it without a TS runner.
 * The resolver arrives as a parameter for the same reason: careerOpsRoot()
 * lives in a .ts module.
 */

import { unsafeDataRootMessage } from "./core/data-root.mjs";

/**
 * Routes that still run with a refused root. `/api/doctor` runs the core's
 * doctor, which reports the refusal itself (`dataRootError` and a warning in
 * its JSON verdict), so refusing it here would hide the one diagnosis that
 * already explains the problem.
 */
const RUNS_WITH_REFUSED_ROOT = new Set(["/api/doctor"]);

/**
 * @param {string} pathname The request path, without the query.
 * @returns {boolean}
 */
function isApiPath(pathname) {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/**
 * Decide whether a request can go ahead with the current data root.
 *
 * Only a refused root stops a request. Any other error from the resolver
 * returns null, so the route meets it exactly as it did before this check.
 *
 * @param {string} pathname The request path, without the query.
 * @param {() => unknown} resolveRoot careerOpsRoot(), or a stand-in in tests.
 * @returns {null | { api: boolean, message: string }} null to let the request
 *   through; otherwise the refusal message, and whether the request is an API
 *   call (answered with JSON) or a page (answered with refusalPage()).
 */
export function dataRootGate(pathname, resolveRoot) {
  if (RUNS_WITH_REFUSED_ROOT.has(pathname)) return null;
  try {
    resolveRoot();
    return null;
  } catch (err) {
    const message = unsafeDataRootMessage(err);
    return message ? { api: isApiPath(pathname), message } : null;
  }
}

/** @param {string} text */
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * The page a refused page request gets, as a complete HTML document.
 *
 * Served by the proxy itself rather than by rewriting to a page of the app.
 * The web launcher binds 127.0.0.1, and under that bind Next sends a proxy
 * rewrite over the network to `localhost` instead of handling it in-process
 * (vercel/next.js#94745). Where localhost does not answer on that bind, every
 * page answered 500. No app code runs for it either, which is right for a data
 * root the app must not touch. A client-side navigation that gets this HTML
 * instead of an RSC payload falls back to a full page load, which lands here.
 *
 * @param {string} message The refusal, as unsafeDataRootMessage() gives it.
 * @returns {string}
 */
export function refusalPage(message) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>career-ops: data folder refused</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 15px/1.6 system-ui, sans-serif; background: #f7f6f3; color: #1a1a1a; }
  main { max-width: 40rem; margin: 12vh auto; padding: 0 1.25rem; }
  h1 { font-size: 1.4rem; margin: 0 0 .75rem; }
  p { margin: 0 0 .75rem; }
  code { word-break: break-all; }
  @media (prefers-color-scheme: dark) { body { background: #0a0a0a; color: #e8e8e8; } }
</style>
</head>
<body>
<main>
<h1>Career-Ops will not use this data folder</h1>
<p><code>${escapeHtml(message)}</code></p>
<p>Restart the web app after you change the setting.</p>
</main>
</body>
</html>
`;
}
