// Pure local-calendar date helpers for the internships calendar view.
// Kept in a browser-safe .mjs module (no Node builtins) so calendar-view.tsx
// can import it directly and `node --test` can unit-test TZ edge cases.

/**
 * Format a Date as YYYY-MM-DD in the local calendar (never UTC).
 *
 * @param {Date} [date]
 * @returns {string}
 */
export function formatLocalDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Add `days` local calendar days to `date` and format as YYYY-MM-DD.
 * Uses local calendar fields (not UTC ms + toISOString) so DST and
 * timezone offsets never shift the target day.
 *
 * @param {Date} date
 * @param {number} days
 * @returns {string}
 */
export function addLocalDays(date, days) {
  return formatLocalDate(
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + days),
  );
}

/**
 * Whole-day difference between two YYYY-MM-DD strings (`toDateStr - fromDateStr`).
 *
 * @param {string} fromDateStr
 * @param {string} toDateStr
 * @returns {number}
 */
export function localDaysUntil(fromDateStr, toDateStr) {
  const [fy, fm, fd] = fromDateStr.split("-").map(Number);
  const [ty, tm, td] = toDateStr.split("-").map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / 86400000);
}

/**
 * Filter and sort events occurring within `[today, today + windowDays]`
 * in the local calendar, attaching whole-day `daysAway`.
 *
 * @template {{date: string}} T
 * @param {T[]} events
 * @param {Date} [now]
 * @param {number} [windowDays]
 * @returns {Array<T & {daysAway: number}>}
 */
export function getUpcomingEvents(events = [], now = new Date(), windowDays = 14) {
  const todayStr = formatLocalDate(now);
  const endStr = addLocalDays(now, windowDays);
  return (Array.isArray(events) ? events : [])
    .filter((e) => e.date >= todayStr && e.date <= endStr)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => ({ ...e, daysAway: localDaysUntil(todayStr, e.date) }));
}
