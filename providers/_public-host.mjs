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
 * @param {string} h - lowercase hostname with no trailing dot, as `URL.hostname` gives it otherwise
 * @returns {boolean}
 */
export function isPublicNamedHost(h) {
  return h.includes('.') && !h.startsWith('[') && !/^\d+(?:\.\d+){0,3}$/.test(h) && !/^0x[0-9a-f]+$/i.test(h)
    && !/(^|\.)(localhost|local|internal|localdomain|home\.arpa|lan)$/.test(h);
}
