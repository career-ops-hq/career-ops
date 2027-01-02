/** @typedef {{ kind: "empty-tab" } | { kind: "elsewhere", count: number } | { kind: "hidden-elsewhere", count: number } | { kind: "no-match" } | { kind: "below-min" } | { kind: "over-commute" } | { kind: "off-shift" }} TrackerEmptyState */
/** @typedef {"show-all" | "show-hidden" | "clear-search" | "clear-min" | "clear-commute" | "clear-shift"} TrackerEmptyActionId */
/** @typedef {{ heading: string, actions: { id: TrackerEmptyActionId, label: string }[] }} TrackerEmptyPresentation */

/**
 * @param {{ tabLabel: string | null, query: string, minScore: number | null, matchesInAll: number, hiddenMatches?: number, maxCommute?: number | null, shiftFiltered?: boolean }} facts
 *   `tabLabel` is null on All. `matchesInAll` counts rows passing the same
 *   search, score, commute and shift filters with no tab restriction, among rows All lists.
 *   `hiddenMatches` counts the matching rows All hides until the closed toggle is on.
 *   `maxCommute` is the commute filter's limit in minutes, null when it is off.
 *   `shiftFiltered` is true while a shift, weekend or employment value is picked.
 * @returns {TrackerEmptyState}
 */
export function trackerEmptyState({ tabLabel, query, minScore, matchesInAll, hiddenMatches = 0, maxCommute = null, shiftFiltered = false }) {
  if (query) {
    if (tabLabel != null && matchesInAll > 0) return { kind: "elsewhere", count: matchesInAll };
    if (tabLabel != null && hiddenMatches > 0) return { kind: "hidden-elsewhere", count: hiddenMatches };
    return { kind: "no-match" };
  }
  if (shiftFiltered) return { kind: "off-shift" };
  if (maxCommute != null) return { kind: "over-commute" };
  return minScore != null ? { kind: "below-min" } : { kind: "empty-tab" };
}

/**
 * Heading and undo actions for an empty tracker table.
 * A search that misses while a score floor is set names both, because clearing
 * only the search leaves the table empty. A commute limit and a shift filter
 * are named the same way, each with its own undo.
 * @param {TrackerEmptyState} state
 * @param {{ tabLabel: string | null, query: string, minScore: number | null, maxCommute?: number | null, shiftFiltered?: boolean }} facts
 * @returns {TrackerEmptyPresentation}
 */
export function trackerEmptyPresentation(state, { tabLabel, query, minScore, maxCommute = null, shiftFiltered = false }) {
  const clearSearch = { id: "clear-search", label: "Clear search" };
  const clearMin = { id: "clear-min", label: "Clear score filter" };
  const clearCommute = { id: "clear-commute", label: "Clear commute filter" };
  const clearShift = { id: "clear-shift", label: "Clear shift filter" };
  const withShift = shiftFiltered ? " with the shift filter" : "";
  const shiftUndo = shiftFiltered ? [clearShift] : [];
  const withinCommute = maxCommute != null ? ` within a ${maxCommute} min commute` : "";
  switch (state.kind) {
    case "empty-tab":
      return { heading: tabLabel ? `No ${tabLabel} applications yet` : "No applications yet", actions: [] };
    case "elsewhere":
      return {
        heading: `No matches for “${query}” in ${tabLabel}${withShift}`,
        actions: [{ id: "show-all", label: `Show ${state.count} in All` }, clearSearch, ...shiftUndo],
      };
    case "hidden-elsewhere":
      return {
        heading: `No matches for “${query}” in ${tabLabel}${withShift}`,
        actions: [{ id: "show-hidden", label: `Show ${state.count} hidden in All` }, clearSearch, ...shiftUndo],
      };
    case "no-match":
      if (minScore != null) {
        return {
          heading: `No matches for “${query}” at score ${minScore.toFixed(1)} or higher${withinCommute}${withShift}`,
          actions: [clearSearch, clearMin, ...(maxCommute != null ? [clearCommute] : []), ...shiftUndo],
        };
      }
      if (maxCommute != null) {
        return { heading: `No matches for “${query}”${withinCommute}${withShift}`, actions: [clearSearch, clearCommute, ...shiftUndo] };
      }
      return { heading: `No matches for “${query}”${withShift}`, actions: [clearSearch, ...shiftUndo] };
    case "below-min":
      return {
        heading: `No ${tabLabel ? `${tabLabel} ` : ""}applications score ${minScore?.toFixed(1)} or higher`,
        actions: [clearMin],
      };
    case "over-commute":
      return {
        heading: `No ${tabLabel ? `${tabLabel} ` : ""}applications${withinCommute}${minScore != null ? ` at score ${minScore.toFixed(1)} or higher` : ""}`,
        actions: minScore != null ? [clearCommute, clearMin] : [clearCommute],
      };
    case "off-shift":
      return {
        heading: `No ${tabLabel ? `${tabLabel} ` : ""}applications${withinCommute}${minScore != null ? ` at score ${minScore.toFixed(1)} or higher` : ""} match the shift filter`,
        actions: [clearShift, ...(maxCommute != null ? [clearCommute] : []), ...(minScore != null ? [clearMin] : [])],
      };
    default: {
      const unhandled = /** @type {never} */ (state);
      throw new Error(`Unknown tracker empty state: ${JSON.stringify(unhandled)}`);
    }
  }
}
