// @ts-check
// Same-origin / loopback guard for the local dashboard's API surface.
//
// The dashboard is local-first: its /api routes spawn child processes and read
// and write the user's files. A route that answers an unauthenticated request
// is therefore a remote-code-execution primitive, reachable two ways:
//
//   F1 — drive-by: any web page the user visits can POST to
//        http://localhost:3000/api/... in the background (classic CSRF).
//   F2 — LAN: a server bound to every interface answers anyone on the same
//        network directly — no browser, no user, no page visit involved.
//
// F1 covers more than the API. A page that re-resolves its own domain to
// 127.0.0.1 (DNS rebinding) reaches the dashboard from the user's own browser as
// same-origin, so the page routes — which render the CV, pipeline and reports —
// are as sensitive as /api and are gated too; see src/proxy.ts's matcher. A
// loopback bind does not close that, because the browser making the request is
// already on the machine. What closes it is the Host filter below: the rebound
// request still carries the attacker's domain in Host.
//
// This module is the pure decision logic behind `src/proxy.ts` (Next 16's
// name for what used to be middleware.ts). It is kept free of node/next
// imports so it runs on the edge runtime and is unit testable in isolation.
//
//   Origin layer (F1): trust Sec-Fetch-Site when the browser sends it, fall
//     back to comparing Origin against Host for older/non-browser clients.
//     An opt-in allowlist of extra origins (CAREER_OPS_ALLOWED_ORIGINS, empty
//     by default) passes this layer regardless of Sec-Fetch-Site: the browser
//     sets Origin itself and a page cannot forge it, so naming an origin is as
//     sound a signal as same-origin is. That is what a local companion client
//     needs — a browser extension speaks from a chrome-extension:// origin,
//     which is always "cross-site" to Fetch Metadata and so blocked outright.
//   Host filter: answer only for loopback OR a host that was opted in via
//     CAREER_OPS_WEB_ALLOWED_HOSTS. Note the loopback half is unconditional and
//     is NOT derived from that variable.
//
// Nothing here closes F2, and nothing here can: Host is chosen by the client,
// so a direct LAN request spelling `Host: localhost` satisfies the filter above.
// Only the interface the server listens on decides who can open the connection
// at all — see bind-host.mjs, which reads the same env value through the same
// parseAllowedHosts so the two cannot disagree about what is exposed. The
// division is by attacker, not by route: the bind answers callers who connect
// directly, this module answers callers who arrive through a browser the user
// already trusts.

/**
 * Canonicalize a bare IPv6 literal to RFC 5952 compressed lowercase form.
 * @param {string} raw
 * @returns {string}
 */
function canonicalizeHostLiteral(raw) {
  if (!raw || !raw.includes(":")) return raw;
  try {
    const parsed = new URL(`http://[${raw}]`).hostname;
    // Only a bare literal may be canonicalized. The parser answers with a
    // bracketed host just when the whole input was one: given
    // "::1]@nas.local/" it reads the prefix as credentials and hands back
    // "nas.local", a host this guard would then trust as if it had been
    // validated. Anything else comes back exactly as written, so it fails the
    // host check it was always meant to fail.
    if (!parsed.startsWith("[") || !parsed.endsWith("]")) return raw;
    return parsed.slice(1, -1);
  } catch {
    return raw;
  }
}

/**
 * Lowercase a Host/authority, drop the port, unwrap and canonicalize an IPv6
 * literal.
 *
 * @param {string | null | undefined} hostHeader
 * @returns {string}
 */
export function normalizeHost(hostHeader) {
  if (!hostHeader) return "";
  const host = String(hostHeader).trim().toLowerCase();
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    if (end === -1) return canonicalizeHostLiteral(host.slice(1));
    // Only a port may follow the bracket. "[::1]@nas.local" is not a host, and
    // reading the literal out of it would answer loopback for a value that was
    // never one.
    const rest = host.slice(end + 1);
    if (rest && !/^:\d*$/.test(rest)) return host;
    return canonicalizeHostLiteral(host.slice(1, end));
  }
  // A single colon is host:port; two or more is a bare IPv6 literal (no port).
  // Only a numeric (or empty) port is stripped — as the bracketed branch
  // already requires. A malformed "localhost:abc" comes back as written and is
  // not read as loopback.
  const colon = host.indexOf(":");
  if (colon === -1) return host;
  if (host.indexOf(":", colon + 1) !== -1) return canonicalizeHostLiteral(host);
  const portPart = host.slice(colon + 1);
  if (!/^\d*$/.test(portPart)) return host;
  return host.slice(0, colon);
}

/**
 * True for localhost, the whole 127.0.0.0/8 range, and the IPv6 loopback.
 *
 * @param {string | null | undefined} host
 * @returns {boolean}
 */
export function isLoopbackHost(host) {
  const h = normalizeHost(host);
  if (h === "localhost" || h === "::1") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/**
 * An origin in the one spelling the allowlist compares on.
 *
 * Lowercased, stripped of trailing slashes, and — for http(s) — of a port that
 * is the scheme's default. The browser never sends one: a page served from
 * http://localhost:80 sets `Origin: http://localhost`. Comparing raw strings
 * therefore rejected an allowlist entry that spelled the port out, which is a
 * spelling someone writing the entry by hand has every reason to choose.
 *
 * Anything the URL parser refuses falls back to the plain string form, so an
 * unparseable entry still matches itself rather than vanishing from the list.
 *
 * @param {string | null | undefined} origin
 * @returns {string}
 */
export function normalizeOrigin(origin) {
  if (!origin) return "";
  const plain = String(origin).trim().replace(/\/+$/, "").toLowerCase();
  if (!plain) return "";
  let url;
  try {
    url = new URL(plain);
  } catch {
    return plain;
  }
  // url.host drops a port that is the scheme's default, which is the whole
  // point here; scheme and host are also all an origin is, so a stray path or
  // query in a hand-written entry cannot smuggle itself into the comparison.
  return url.host ? `${url.protocol}//${url.host}` : plain;
}

/**
 * Parse the origin allowlist ("chrome-extension://abc, http://localhost:3000")
 * into a Set. Unset or blank means an empty Set: no extra origin is trusted
 * unless the user names it, so the guard's default behaviour is unchanged.
 *
 * @param {string | undefined} envValue
 * @returns {Set<string>}
 */
export function parseAllowedOrigins(envValue) {
  const out = new Set();
  if (!envValue) return out;
  for (const token of String(envValue).split(/[\s,]+/)) {
    const o = normalizeOrigin(token);
    if (o) out.add(o);
  }
  return out;
}

/**
 * Parse the opt-in env value ("host1, host2:port host3") into a Set of hosts.
 *
 * @param {string | undefined} envValue
 * @returns {Set<string>}
 */
export function parseAllowedHosts(envValue) {
  const out = new Set();
  if (!envValue) return out;
  for (const token of String(envValue).split(/[\s,]+/)) {
    const h = normalizeHost(token);
    if (h) out.add(h);
  }
  return out;
}

/** @param {string} reason */
function block(reason) {
  return { ok: false, status: 403, reason };
}

/**
 * Decide whether an /api request may proceed.
 * @param {object} req
 * @param {string|null} req.secFetchSite  Sec-Fetch-Site header, if any
 * @param {string|null} req.origin        Origin header, if any
 * @param {string|null} req.host          Host header
 * @param {Set<string>} req.allowedHosts  extra non-loopback hosts opted in
 * @param {Set<string>} [req.allowedOrigins] extra origins allowed to call the API
 * @returns {{ok: true} | {ok: false, status: number, reason: string}}
 */
export function checkRequest({ secFetchSite, origin, host, allowedHosts, allowedOrigins }) {
  // Host filter (see header — NOT the LAN control): loopback, or an opted-in
  // host. A direct client picks its own Host, so this cannot be what closes F2.
  const normalizedHost = normalizeHost(host);
  if (!normalizedHost) return block("missing Host header");
  const hostAllowed = isLoopbackHost(normalizedHost) || (allowedHosts && allowedHosts.has(normalizedHost));
  if (!hostAllowed) {
    return block(
      "this host is not allowed; the dashboard serves loopback only unless CAREER_OPS_WEB_ALLOWED_HOSTS opts it in",
    );
  }

  // Origin layer (F1), allowlist: an explicitly named origin passes before
  // Fetch Metadata is consulted, because a legitimate non-page client is
  // always "cross-site" to the browser. "null" is an opaque origin (sandboxed
  // iframe, data: URL), never a real client, so it can never be allowlisted.
  if (origin != null && origin !== "null" && allowedOrigins && allowedOrigins.size > 0) {
    if (allowedOrigins.has(normalizeOrigin(origin))) return { ok: true };
  }

  // Origin layer (F1), primary: the Fetch Metadata signal, when present.
  //   same-origin — the app's own fetch()          → allow
  //   none         — a direct navigation/bookmark   → allow (not attacker-forgeable)
  //   same-site / cross-site — another origin        → block
  if (secFetchSite) {
    if (secFetchSite === "same-origin" || secFetchSite === "none") return { ok: true };
    return block(`cross-origin request refused (Sec-Fetch-Site: ${secFetchSite})`);
  }

  // Origin layer, fallback: no Fetch Metadata (old browser / non-browser).
  // If an Origin is present it must match Host; absent Origin (curl, server
  // fetch) cannot be a browser CSRF, so allow it.
  if (origin == null) return { ok: true };
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    return block("invalid Origin header"); // includes the opaque "null" origin
  }
  const originHost = originUrl.host.toLowerCase();
  // Normalize the Host header the same way the browser normalized Origin:
  // new URL(origin) drops the scheme's default port (localhost:80 on http,
  // localhost:443 on https), so compare against the host part of
  // <origin scheme>//<Host>. A default-port deployment (e.g. PORT=80 behind a
  // reverse proxy) is the same origin, not a mismatch. A Host that is not a
  // bare host[:port] (a path, query, fragment, userinfo or empty port part —
  // /[/?#@]/ or a trailing ":") is compared as written, so it never matches.
  const rawHost = String(host).trim();
  if (!/^(\[[0-9a-f:.]+\]|[^\s/?#@:[\]]+)(:\d+)?$/i.test(rawHost)) {
    return block("cross-origin request refused (Origin does not match Host)");
  }
  let hostHost;
  try {
    hostHost = new URL(`${originUrl.protocol}//${rawHost}`).host.toLowerCase();
  } catch {
    hostHost = rawHost.toLowerCase();
  }
  if (originHost !== hostHost) {
    return block("cross-origin request refused (Origin does not match Host)");
  }
  return { ok: true };
}
