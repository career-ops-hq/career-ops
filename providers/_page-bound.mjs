// @ts-check
// One reading of "how many pages may this walk read", for every provider.
//
// A provider's page bound has two sources: `max_pages` on the portals entry,
// which is the user's setting, and `ctx.maxPages`, which is a caller-side bound
// — verify-portals' health probe passes 1 to read a single page. Providers that
// read only the first walked their whole entry bound during a probe, so a health
// check cost dozens of requests and looked like a scan.
//
// Both are read here, so the rule lives in one place: the entry's setting wins
// over the provider default and is capped by it, and a caller's bound wins over
// both because it is the narrowest thing asked for. A probe wider than the entry
// keeps the entry's bound.
//
// Both are read as whole numbers only. `Number()` would take "5" as five and
// `true` as one, and no provider accepted either before this rule was shared, so
// a quoted or boolean setting falls back to the default instead of quietly
// changing how many pages a scan walks.

/**
 * The page count a walk may read.
 *
 * @param {{ max_pages?: unknown } | null | undefined} entry - portals.yml entry.
 * @param {{ maxPages?: unknown } | null | undefined} ctx - provider context.
 * @param {{ defaultMax: number, cap?: number }} options
 *   `defaultMax` is the provider's own default, `cap` its hard ceiling.
 * @returns {number}
 */
export function resolvePageBound(entry, ctx, { defaultMax, cap = Infinity }) {
  const configured = entry?.max_pages;
  const entryMax = Number.isInteger(configured) && configured > 0
    ? Math.min(configured, cap)
    : Math.min(defaultMax, cap);

  const caller = ctx?.maxPages;
  if (typeof caller === 'number' && Number.isFinite(caller) && caller > 0) {
    // A positive fractional caller bound (e.g. 0.5) asked for the narrowest
    // walk there is: honour it as one page instead of falling back to the
    // entry's bound.
    return Math.min(entryMax, Math.max(1, Math.floor(caller)));
  }
  return entryMax;
}
