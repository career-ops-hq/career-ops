// Per-entry response cap for portals.yml boards. Side-effect free on purpose: scan.mjs loads the
// data root's .env when imported, so audit-portals.mjs takes this helper from here, not from scan.mjs.

/**
 * Apply an entry's `max_response_mb` to the ctx a provider fetches with.
 *
 * fetchJson / fetchText / fetchResponse refuse a body over
 * DEFAULT_MAX_BODY_BYTES (_http.mjs) unless the call passes `maxBytes`. A
 * board that is legitimately bigger sets `max_response_mb` on its own
 * portals.yml entry; the setting is the user's, so it wins over a `maxBytes`
 * the provider passes, and every other entry keeps the default. An entry
 * without the key leaves the ctx as it is. So does a value that is not a YAML
 * number (a quoted string, a boolean, a list) or that does not come to a whole
 * positive finite byte count, with a warning naming the entry.
 *
 * @param {object} ctx - The per-entry ctx; its fetchers are replaced in place.
 * @param {{ name?: string, max_response_mb?: unknown }} entry
 * @returns {object} The same ctx.
 */
const BASE_FETCH = Symbol('entryResponseCapBase');
// A board body is a page of JSON/HTML, not a download: cap the per-entry setting
// so a portals.yml entry cannot turn the 10 MB default into an unbounded buffer.
const MAX_RESPONSE_MB = 1024;

export function applyEntryResponseCap(ctx, entry) {
  const raw = entry?.max_response_mb;
  const uncappedBytes = typeof raw === 'number' ? Math.floor(raw * 1024 * 1024) : NaN;
  const maxBytes = Number.isFinite(uncappedBytes)
    ? Math.min(uncappedBytes, MAX_RESPONSE_MB * 1024 * 1024)
    : NaN;
  const valid = raw !== undefined && raw !== null && Number.isFinite(maxBytes) && maxBytes >= 1;
  if ((raw !== undefined && raw !== null) && !valid) {
    console.error(`⚠️  ${entry?.name}: max_response_mb must be a positive number, got ${JSON.stringify(raw)} — ignored`);
  }
  for (const method of ['fetchJson', 'fetchText', 'fetchResponse']) {
    const current = ctx[method];
    const base = current?.[BASE_FETCH] ?? current;
    if (typeof base !== 'function') continue;
    if (!valid) {
      if (current?.[BASE_FETCH]) ctx[method] = base;
      continue;
    }
    const wrapped = function(url, opts = {}) { return base.call(this, url, { ...opts, maxBytes }); };
    wrapped[BASE_FETCH] = base;
    ctx[method] = wrapped;
  }
  return ctx;
}
