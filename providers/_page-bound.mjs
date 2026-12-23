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
  const configured = Number(entry?.max_pages);
  const entryMax = Number.isInteger(configured) && configured > 0
    ? Math.min(configured, cap)
    : Math.min(defaultMax, cap);

  const caller = Number(ctx?.maxPages);
  return Number.isInteger(caller) && caller > 0 ? Math.min(entryMax, caller) : entryMax;
}
