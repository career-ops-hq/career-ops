// The portals.yml filter values a scheduled scan falls back to when its own
// list is left empty. Mirrors writeJobPortals() in
// web/scripts/scheduled-jobs-runner.mjs: an empty job list keeps the matching
// portals.yml list, a non-empty one replaces it (#8473).
//
// Pure and browser-safe so the schedule forms can import it.

/** @typedef {{ positive: string[], negative: string[], negativeFull: string[], hasTitleFilterFull: boolean, allow: string[], block: string[], blockHard: string[], alwaysAllow: string[] }} PortalsFilterDefaults */

/** @param {unknown} value */
function wordList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim());
}

/** @param {unknown} section */
function mapping(section) {
  return section && typeof section === "object" && !Array.isArray(section) ? section : {};
}

/**
 * The filter lists as portals.yml states them.
 * @param {unknown} doc parsed portals.yml
 * @returns {PortalsFilterDefaults}
 */
export function portalsFilterDefaults(doc) {
  const root = mapping(doc);
  const title = mapping(root.title_filter);
  const titleFull = mapping(root.title_filter_full);
  const location = mapping(root.location_filter);
  return {
    positive: wordList(title.positive),
    negative: wordList(title.negative),
    negativeFull: wordList(titleFull.negative),
    hasTitleFilterFull: Boolean(root.title_filter_full),
    allow: wordList(location.allow),
    block: wordList(location.block),
    blockHard: wordList(location.block_hard),
    alwaysAllow: wordList(location.always_allow),
  };
}

/** Job filters in form order, with the portals.yml list each empty one uses. */
export const PORTALS_DEFAULTS_FIELDS = Object.freeze([
  { field: "positive", label: "Roles to find" },
  { field: "negative", label: "Exclude" },
  { field: "allow", label: "City or location" },
  { field: "alwaysAllow", label: "Always include" },
  { field: "block", label: "Exclude locations" },
  { field: "blockHard", label: "Never include" },
]);

/**
 * Lists the job leaves empty, so the scan uses the portals.yml list shown.
 * A full scan reads title_filter_full.negative when portals.yml has one (#8473);
 * the portals engine and an empty title_filter_full read title_filter.negative.
 *
 * @param {Record<string, unknown>} filters the job's ExploreFilters
 * @param {PortalsFilterDefaults | null | undefined} defaults from portalsFilterDefaults()
 * @param {string} [engine] "full" or "portals"
 * @returns {{ field: string, label: string, values: string[] }[]}
 */
export function emptyListDefaults(filters, defaults, engine = "full") {
  if (!defaults) return [];
  const job = mapping(filters);
  // writeJobPortals() keeps an explicitly empty title_filter_full.negative as
  // [], and only absent title_filter_full falls back to title_filter.negative.
  const negative = engine === "full" && defaults.hasTitleFilterFull ? defaults.negativeFull ?? [] : defaults.negative ?? [];
  return PORTALS_DEFAULTS_FIELDS
    .map(({ field, label }) => ({
      field,
      label,
      values: field === "negative" ? wordList(negative) : wordList(defaults[field]),
    }))
    .filter(({ field, values }) => values.length > 0 && !(Array.isArray(job[field]) && job[field].length > 0));
}
