// Direct TCP/TLS connector for undici Agents that controls the TLS ClientHello.
//
// undici's built-in buildConnector() always passes
// `ALPNProtocols: allowH2 ? ['http/1.1', 'h2'] : ['http/1.1']` to tls.connect(),
// and Node's default ClientHello offers about fifty cipher suites (DHE, DSS,
// ARIA, CCM) and eight key share groups that no browser sends. Cloudflare in
// front of some ATS hosts answers such a ClientHello with HTTP 429 or 403 and
// `cf-mitigated: challenge`.
//
// - A host that BROWSER_LIKE_TLS_HOST_RES matches gets a browser-like
//   ClientHello: BROWSER_LIKE_TLS below, with ALPN `h2, http/1.1`. undici reads
//   the protocol the server picked from the socket, so such a connection runs
//   HTTP/2 when the server chooses it.
// - Every other host gets Node's default TLS options with ALPN `http/1.1`,
//   what undici 7 sent by default (v1.40.0). Some hosts, www.jobbank.gc.ca
//   for one, reset a handshake that offers no ALPN at all (#9558).
//
// Zero npm dependencies: built solely on node:net, node:tls and node:crypto so
// callers that run without undici never fail to import this helper.

import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_KEEP_ALIVE_DELAY_MS = 60_000;
const MAX_TIMER_MS = 2_147_483_647;

// Add a host only after a live check shows that Cloudflare challenges Node's
// default ClientHello there and accepts BROWSER_LIKE_TLS.
const BROWSER_LIKE_TLS_HOST_RES = [
  /(?:^|\.)myworkday(?:jobs|site)\.com\.?$/i, // Workday tenants
  /^ats\.rippling\.com\.?$/i, // Rippling job boards
];

/** True for a host whose connections use BROWSER_LIKE_TLS. */
export function isBrowserLikeTlsHost(hostname) {
  return typeof hostname === 'string' && BROWSER_LIKE_TLS_HOST_RES.some((re) => re.test(hostname));
}

// The key share groups Chrome offers, the post-quantum hybrid first. OpenSSL
// before 3.5 does not know X25519MLKEM768 and rejects the whole list, so the
// list is checked once and falls back to the classic groups.
const BROWSER_LIKE_GROUPS = 'X25519MLKEM768:X25519:P-256:P-384';
const CLASSIC_GROUPS = 'X25519:P-256:P-384';

/** The first group list this OpenSSL build accepts, or undefined for none. */
export function supportedGroups(candidates = [BROWSER_LIKE_GROUPS, CLASSIC_GROUPS]) {
  for (const ecdhCurve of candidates) {
    try {
      tls.createSecureContext({ ecdhCurve });
      return ecdhCurve;
    } catch {
      // Unknown group name in this OpenSSL build: try the next list.
    }
  }
  return undefined;
}

const groups = supportedGroups();

/**
 * TLS options for a host that isBrowserLikeTlsHost() accepts. Cipher suites
 * and signature algorithms are Chrome's, in Chrome's order. The list keeps
 * Chrome's last four static-RSA suites on purpose: leaving them out changes the
 * cipher list that the fingerprint is built from. A TLS 1.3 connection never
 * uses them; a TLS 1.2 server may still pick one, as it may for Chrome.
 * `requestOCSP` adds the status_request extension and
 * SSL_OP_NO_ENCRYPT_THEN_MAC drops encrypt_then_mac, as in Chrome's
 * ClientHello. GREASE values, extension order and certificate compression are
 * outside what OpenSSL can set.
 */
export const BROWSER_LIKE_TLS = Object.freeze({
  ciphers: [
    'TLS_AES_128_GCM_SHA256', 'TLS_AES_256_GCM_SHA384', 'TLS_CHACHA20_POLY1305_SHA256',
    'ECDHE-ECDSA-AES128-GCM-SHA256', 'ECDHE-RSA-AES128-GCM-SHA256',
    'ECDHE-ECDSA-AES256-GCM-SHA384', 'ECDHE-RSA-AES256-GCM-SHA384',
    'ECDHE-ECDSA-CHACHA20-POLY1305', 'ECDHE-RSA-CHACHA20-POLY1305',
    'ECDHE-RSA-AES128-SHA', 'ECDHE-RSA-AES256-SHA',
    'AES128-GCM-SHA256', 'AES256-GCM-SHA384', 'AES128-SHA', 'AES256-SHA',
  ].join(':'),
  sigalgs: [
    'ecdsa_secp256r1_sha256', 'rsa_pss_rsae_sha256', 'rsa_pkcs1_sha256',
    'ecdsa_secp384r1_sha384', 'rsa_pss_rsae_sha384', 'rsa_pkcs1_sha384',
    'rsa_pss_rsae_sha512', 'rsa_pkcs1_sha512',
  ].join(':'),
  ...(groups ? { ecdhCurve: groups } : {}),
  requestOCSP: true,
  secureOptions: crypto.constants.SSL_OP_NO_ENCRYPT_THEN_MAC ?? 0,
  ALPNProtocols: ['h2', 'http/1.1'],
});

function stripHostBracketsAndPort(value) {
  if (!value) return '';
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value.slice(1) : value.slice(1, end);
  }
  if (net.isIP(value)) return value;
  return value.replace(/:\d+$/, '');
}

function resolveServerName(servername, configuredServername, host, hostname) {
  const explicit = servername || configuredServername;
  if (explicit) {
    const bare = stripHostBracketsAndPort(explicit).replace(/\.+$/, '');
    return !bare || net.isIP(bare) ? undefined : bare;
  }
  if (host) {
    const bare = stripHostBracketsAndPort(host).replace(/\.+$/, '');
    if (bare && !net.isIP(bare)) return bare;
  }
  if (hostname) {
    const bare = stripHostBracketsAndPort(hostname).replace(/\.+$/, '');
    if (bare && !net.isIP(bare)) return bare;
  }
  return undefined;
}

/**
 * Create an undici-compatible `connect(opts, callback)` function. A caller's
 * `ALPNProtocols` is always dropped: a host that isBrowserLikeTlsHost() accepts
 * gets BROWSER_LIKE_TLS, and every other host offers `http/1.1`. Other TLS
 * options the caller passes (`ca`, `ciphers`, …) override BROWSER_LIKE_TLS.
 *
 * @param {Record<string, any>} [connectOpts]
 * @returns {(opts: Record<string, any>, callback: (err: Error | null, socket: any) => void) => any}
 */
export function createDirectConnect(connectOpts = {}) {
  const {
    ALPNProtocols: _ignoredUpper,
    alpnProtocols: _ignoredLower,
    timeout,
    keepAlive,
    keepAliveInitialDelay,
    servername: configuredServername,
    socketPath,
    path: configuredPath,
    ...tlsBaseOpts
  } = connectOpts ?? {};
  const ipcPath = configuredPath !== undefined ? configuredPath : socketPath;

  const timeoutMs = timeout === 0 || timeout === false
    ? 0
    : (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0 && timeout <= MAX_TIMER_MS
      ? timeout
      : DEFAULT_CONNECT_TIMEOUT_MS);
  const keepAliveEnabled = keepAlive == null ? true : Boolean(keepAlive);
  const keepAliveDelay = typeof keepAliveInitialDelay === 'number' && Number.isFinite(keepAliveInitialDelay) && keepAliveInitialDelay >= 0
    ? Math.min(keepAliveInitialDelay, MAX_TIMER_MS)
    : DEFAULT_KEEP_ALIVE_DELAY_MS;

  return function directConnect({ hostname, host, protocol, port, servername, localAddress, httpSocket }, callback) {
    const isHttps = protocol === 'https:';
    const portNum = Number(port) || (isHttps ? 443 : 80);

    let cb = typeof callback === 'function' ? callback : null;
    let timer = null;
    const done = (err, sock) => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (!cb) return;
      const fn = cb;
      cb = null;
      fn(err, sock);
    };

    if (!isHttps && httpSocket) {
      const err = new Error('httpSocket can only be sent on TLS upgrade');
      queueMicrotask(() => done(err, null));
      return httpSocket;
    }

    const socket = isHttps
      ? (() => {
        const resolvedServername = resolveServerName(servername, configuredServername, host, hostname);
        const tlsOpts = {
          highWaterMark: 16384,
          ...(isBrowserLikeTlsHost(resolvedServername ?? hostname) ? BROWSER_LIKE_TLS : { ALPNProtocols: ['http/1.1'] }),
          ...tlsBaseOpts,
          ...(ipcPath !== undefined ? { path: ipcPath } : { host: hostname, port: portNum }),
          ...(resolvedServername ? { servername: resolvedServername } : {}),
          ...(localAddress ? { localAddress } : {}),
          ...(httpSocket ? { socket: httpSocket } : {}),
        };
        return tls.connect(tlsOpts);
      })()
      : net.connect({
        highWaterMark: 64 * 1024,
        ...tlsBaseOpts,
        ...(ipcPath !== undefined ? { path: ipcPath } : { host: hostname, port: portNum }),
        ...(localAddress ? { localAddress } : {}),
      });

    if (keepAliveEnabled && typeof socket.setKeepAlive === 'function') {
      socket.setKeepAlive(true, keepAliveDelay);
    }
    if (typeof socket.setNoDelay === 'function') {
      socket.setNoDelay(true);
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        const err = new Error(`Connect Timeout Error (attempted address: ${hostname}:${portNum}, timeout: ${timeoutMs}ms)`);
        /** @type {any} */ (err).code = 'UND_ERR_CONNECT_TIMEOUT';
        done(err, null);
        socket.destroy(err);
      }, timeoutMs);
    }

    socket.once(isHttps ? 'secureConnect' : 'connect', () => done(null, socket));
    socket.on('error', (err) => done(err, null));

    return socket;
  };
}

export const directConnect = createDirectConnect();
