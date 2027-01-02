// @ts-check

/**
 * Whether a hostname is a public DNS name: it has a dot, and it is not an IP
 * address (dotted, decimal, hex or a bracketed IPv6 literal) or a local name
 * such as `localhost`, `.internal` or `.lan`.
 *
 * Providers for boards on an employer's own domain use it to refuse a
 * `careers_url` that points at a machine on the local network. It reads the
 * name only and resolves nothing: private resolved addresses are blocked by the
 * shared DNS guard.
 *
 * A wildcard-DNS host such as `127.0.0.1.nip.io` (or `10.0.0.1.nip.io`,
 * `a.0x7f000001.nip.io`, `localhost.nip.io`) is a name that encodes a private
 * address, and it must be refused too: the helper's own promise is to keep a
 * `careers_url` off the local network, and the remaining DNS guard is
 * opt-out-able (`CAREER_OPS_NO_DNS_CACHE=1`).
 *
 * @param {string} h - lowercase hostname with no trailing dot, as `URL.hostname` gives it otherwise
 * @returns {boolean}
 */
export function isPublicNamedHost(h) {
  if (!h.includes('.') || h.startsWith('[')) return false;
  // A whole-host literal in any spelling.
  if (/^\d+(?:\.\d+){0,3}$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return false;
  // A local name as the suffix (the original rule), or `localhost`/`internal`
  // anywhere (metadata.google.internal.nip.io carries one ahead of a
  // wildcard-DNS tail). `local.example.com` stays a public name: a label that
  // merely reads "local" is not a suffix.
  if (/(^|\.)(localhost|local|internal|localdomain|home\.arpa|lan)$/.test(h)) return false;
  if (/(^|\.)(localhost|internal)($|\.)/.test(h)) return false;
  const labels = h.split('.');
  // A dotted IPv4 spread over consecutive labels (127.0.0.1.nip.io): four
  // numeric labels in a row, each a valid octet. The dashed form some
  // wildcard-DNS services also resolve (127-0-0-1.nip.io, or with a service
  // prefix such as app-127-0-0-1.nip.io) is the same address in one label.
  for (let i = 0; i + 4 <= labels.length; i++) {
    if (labels.slice(i, i + 4).every((l) => /^\d{1,3}$/.test(l) && Number(l) <= 255)) return false;
  }
  if (labels.some((l) => { const m = /(?:^|-)(\d{1,3})-(\d{1,3})-(\d{1,3})-(\d{1,3})$/.exec(l); return m !== null && m.slice(1).every((o) => Number(o) <= 255); })) return false;
  // A decimal or hex IP shorthand as a label (2130706433, 0x7f000001 — the
  // shapes wildcard-DNS services encode; a plain "1.example.com" is fine). The
  // private ranges written as one decimal number are at least 8 digits long, so
  // a short numeric label such as "1234" (jobs.1234.com) stays a public name.
  if (labels.some((l) => /^0x[0-9a-f]+$/i.test(l) || /^\d{8,10}$/.test(l))) return false;
  return true;
}
