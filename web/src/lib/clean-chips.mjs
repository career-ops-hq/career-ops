import { cleanFilterWords } from "./core/filter-words.mjs";

/**
 * Upper bound on a keyword list — a sanity rail against a pathological paste
 * (a whole spreadsheet column, a JSON blob), NOT a limit on how many keywords a
 * search may use.
 *
 * It was 16, which is smaller than the config it has to carry:
 *
 * 1. `templates/portals.example.yml` ships **37** `title_filter.positive`
 *    keywords, so the project's own default could not survive a round-trip
 *    through the Explorer. seedExploreFilters() read 37 and handed the scanner
 *    16, with nothing shown to the user. The CLI reads the same portals.yml and
 *    uses all 37 — so `scan` and the web Explorer silently ran different
 *    searches off one config file.
 *
 * 2. Worse, the cap applied to a MERGE. filter-builder's commit() cleans
 *    `[...existing, ...pasted]`, so on any list already over the cap, adding a
 *    single chip kept the first 16 entries, dropped the other 21, and did not
 *    append the new chip either — a keystroke that deletes data.
 *
 * The bound stays because unbounded is not a property worth having on a value
 * that gets serialized into a YAML file and passed to a scanner; it is just
 * sized to bound the process rather than the user.
 */
export const CHIP_CAP = 512;

/** Trim, drop empties, de-dupe case-insensitively, cap length. */
export function cleanChips(v) {
  return cleanFilterWords(v, CHIP_CAP);
}
