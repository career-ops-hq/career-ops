// @ts-check
// plugins/_net.mjs — SSRF egress validation for the plugin guarded fetch.
//
// Pure, side-effect-free import (no top-level work) so the engine's
// byte-identical-when-opted-out guarantee is preserved. Uses ONLY node builtins
// (node:dns, node:net) plus providers/_ip-guard.mjs, which itself needs only
// node:async_hooks and is already loaded by every scan — NOT undici (Node's
// global fetch is powered by an INTERNAL undici that is not importable as the
// `undici` module in a zero-dep install, so we never depend on it).
//
// Honest scope: this resolves a hostname and rejects private/loopback/link-
// local/metadata destinations on EVERY redirect hop. It binds an HONEST plugin
// that routes through ctx.fetch. It is tamper-evidence + a footgun guard, NOT
// containment against malicious code (which can call node:net directly). A
// residual DNS-rebinding window exists because global fetch re-resolves at
// connect time; documented plainly in plugins/README.md (no overclaim).

import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isBlockedAddress } from '../providers/_ip-guard.mjs';

/**
 * Is an IP address in a range a plugin must never reach (SSRF targets)?
 *
 * The ranges are the providers' list (providers/_ip-guard.mjs), so a plugin
 * and a provider refuse the same addresses. This file kept its own copy until
 * it fell behind: 198.18/15, the rest of fe80::/10, ff00::/8 and the
 * IPv4-compatible spellings (::127.0.0.1, ::7f00:1) all passed here while the
 * provider guard refused them.
 * @param {string} ip
 * @returns {boolean}
 */
export function isBlockedIp(ip) {
  if (isIP(ip) === 0) return true; // not a valid IP → reject (fail-closed)
  return isBlockedAddress(ip);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

// How long to wait for DNS before giving up. The guarded fetch's own timeout only
// starts once the connection is attempted, so without this a resolver that never
// answers would hold a plugin call until the hook's outer timeout.
export const DEFAULT_DNS_TIMEOUT_MS = 5_000;
// setTimeout treats anything above this (2^31-1 ms, ~24.8 days) as 1 ms.
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Resolve a hostname and reject if ANY resolved address is blocked. Returns the
 * validated addresses. Throws on a blocked, unresolvable or too-slow host.
 *
 * The timeout stops WAITING; the underlying getaddrinfo call cannot be cancelled
 * and finishes in the background, which is harmless (its result is discarded).
 * @param {string} hostname
 * @param {{ allowsLocalhost?: boolean, timeoutMs?: number, lookup?: typeof dnsLookup }} [opts]
 *   `lookup` replaces the resolver (tests only).
 * @returns {Promise<string[]>}
 */
export function normalizeHostEntry(raw) {
  let s = String(raw ?? '').trim().replace(/^\[|\]$/g, '');
  const pct = s.indexOf('%');
  if (pct !== -1) {
    const before = s.slice(0, pct);
    if (isIP(before) === 6) s = before;
  }
  s = s.replace(/\.+$/, '').toLowerCase();
  if (isIP(s) === 6) {
    try {
      return new URL(`http://[${s}]/`).hostname.slice(1, -1);
    } catch {
      return s;
    }
  }
  return s;
}

export function isLoopbackHost(raw) {
  const host = normalizeHostEntry(raw);
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (isIP(host) === 4) return host.split('.')[0] === '127';
  if (host === '::1') return true;
  if (/^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host)) return true;
  return false;
}

export async function resolveAndValidate(hostname, { allowsLocalhost = false, timeoutMs = DEFAULT_DNS_TIMEOUT_MS, lookup = dnsLookup } = {}) {
  const lookupHost = String(hostname ?? '').trim().replace(/^\[|\]$/g, '');
  const clean = normalizeHostEntry(hostname);
  if (!clean || !lookupHost) throw new Error('plugin egress: empty hostname');

  // An IP literal host: validate directly (no DNS).
  if (isIP(clean)) {
    if (isBlockedIp(clean)) {
      if (allowsLocalhost && isLoopbackLiteral(clean)) return [clean];
      throw new Error(`plugin egress to ${clean} is blocked (private/loopback/metadata range)`);
    }
    return [clean];
  }

  const lower = clean.toLowerCase();
  const isLoopbackName = LOOPBACK_HOSTS.has(lower) || lower.endsWith('.localhost');
  if (isLoopbackName && !allowsLocalhost) {
    throw new Error(`plugin egress to ${clean} is blocked (loopback host without allowsLocalhost)`);
  }
  // Only exact non-trailing-dot loopback names skip DNS; trailing-dot and
  // subdomain forms (e.g. `localhost.`, `sub.localhost`) validate DNS answers.
  if (LOOPBACK_HOSTS.has(lookupHost.toLowerCase())) {
    return ['127.0.0.1'];
  }
  if (lower.endsWith('.local') || lower.endsWith('.internal')) {
    throw new Error(`plugin egress to ${clean} is blocked (private/internal hostname)`);
  }

  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMER_MS ? timeoutMs : DEFAULT_DNS_TIMEOUT_MS;
  let addrs;
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`DNS lookup timed out after ${limit}ms`);
        // @ts-ignore
        err.code = 'dns_timeout';
        reject(err);
      }, limit);
    });
    // A late rejection from the abandoned lookup must not become an unhandled one.
    const pending = Promise.resolve(lookup(lookupHost, { all: true }));
    pending.catch(() => {});
    addrs = await Promise.race([pending, timeout]);
  } catch (err) {
    throw new Error(`plugin egress: cannot resolve ${lookupHost} — ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
  if (!addrs.length) throw new Error(`plugin egress: ${lookupHost} resolved to no addresses`);
  for (const { address } of addrs) {
    if (isBlockedIp(address)) {
      if (allowsLocalhost && isLoopbackLiteral(address)) continue;
      throw new Error(`plugin egress: ${lookupHost} resolves to a blocked address (${address}) — possible SSRF/rebinding`);
    }
  }
  return addrs.map(a => a.address);
}

function isLoopbackLiteral(ip) {
  const bare = normalizeHostEntry(ip);
  return isIP(bare) !== 0 && isLoopbackHost(bare);
}
