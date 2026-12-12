#!/usr/bin/env node
// lib/site-cookies.mjs — the fixed cookie a site needs before it serves a page.
//
//   node lib/site-cookies.mjs <url>
//
// Exit 0: stdout is the `Cookie` value for that URL, or empty when the host
//         needs none.
// Exit 2: not an http(s) URL.
//
// Some boards answer a client without a given cookie with a JavaScript page
// that sets the cookie and reloads, never with the page asked for. curl, the
// providers and the worker's WebFetch run no JavaScript, so they read that page
// instead of the listing or the posting. Each entry here is a cookie the site's
// own script sets for every visitor, no session or account: sending it is what
// a browser does after the first page.
//
// Net-Empregos (measured 2026-12-09): a request without `nechk=1` is
// redirected, HTTP 200, to `/nechk.html?r=<path>`, whose script sets
// `nechk=1; domain=.net-empregos.com; path=/; max-age=2592000` and reloads the
// path. With the cookie the posting and listing pages are served directly.
//
// batch/batch-runner.sh calls this on every hop of its JD prefetch;
// providers/netempregos.mjs sends it on every listing page.

import { isMainModule } from './is-main-module.mjs';

/** Host suffix (the host itself or a subdomain) → cookie. */
const SITE_COOKIES = [
  { domain: 'net-empregos.com', cookie: 'nechk=1' },
];

/**
 * @param {string} rawUrl
 * @returns {string} the Cookie header value, or '' when the host needs none
 */
export function siteCookieFor(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  for (const { domain, cookie } of SITE_COOKIES) {
    if (host === domain || host.endsWith(`.${domain}`)) return cookie;
  }
  return '';
}

const USAGE = `Usage: node lib/site-cookies.mjs <url>

Prints the Cookie value a site needs before it serves <url>, or nothing when
the host needs none. Exit 2 when <url> is not an http(s) URL.
`;

if (isMainModule(import.meta.url)) {
  const raw = process.argv[2] ?? '';
  if (raw === '--help' || raw === '-h') {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  let ok = false;
  try {
    const { protocol } = new URL(raw);
    ok = protocol === 'http:' || protocol === 'https:';
  } catch { /* not a URL */ }
  if (!ok) {
    process.stderr.write('site-cookies: expected an http(s) URL\n');
    process.exit(2);
  }
  process.stdout.write(siteCookieFor(raw));
}
