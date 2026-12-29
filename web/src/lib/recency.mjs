// The "Posted within" choices of the filter form.

export const RECENCY = Object.freeze([
  { label: "24h", days: 1 },
  { label: "3d", days: 3 },
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
]);

/**
 * The choices to show for a window. A saved scan can hold one that has no
 * button (2 days, say). It gets its own, in order, so the form never shows a
 * window with nothing selected.
 *
 * @param {unknown} sinceDays
 * @returns {ReadonlyArray<{label: string, days: number}>}
 */
export function recencyOptions(sinceDays) {
  if (typeof sinceDays !== "number" || !Number.isInteger(sinceDays) || sinceDays < 1) return RECENCY;
  if (RECENCY.some((option) => option.days === sinceDays)) return RECENCY;
  return [...RECENCY, { label: `${sinceDays}d`, days: sinceDays }].sort((a, b) => a.days - b.days);
}
