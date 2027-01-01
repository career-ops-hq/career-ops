// Words on the Scheduled scans page. The stored cadence stays
// `{ every, unit }`. This is only how that pair is said.

export const SCHEDULED_SCANS_INTRO =
  "Checks job boards on a schedule and adds new roles to your pipeline.";

export const FILTER_FALLBACK_NOTE =
  "A filter list left empty uses the matching list in your portals.yml. Title keywords set here take precedence, except when a saved company has its own positive title keywords. With none set here, a scheduled full scan uses the title_filter keywords, even when title_filter_full has its own. A location in always_allow is kept even when a block list matches it, but never when block_hard matches it.";

export const EMPTY_SCHEDULES_HINT = "Add a schedule to check job boards for new roles.";

/**
 * @param {string} engine "full" checks public boards. Anything else checks saved companies.
 */
export function scanEngineLabel(engine) {
  return engine === "full" ? "All job boards" : "Saved companies";
}

/**
 * @param {string} engine
 */
export function scanEngineDetail(engine) {
  return engine === "full"
    ? "Checks public job boards (Greenhouse, Lever, Ashby, Workday)."
    : "Checks every enabled company in your portals.yml. A broad search also checks its job boards.";
}

/**
 * @param {string | undefined} scope "company-only" checks the saved list alone, "no-web-search" leaves out
 * the search queries, and anything else is broad.
 */
export function scanScopeLabel(scope) {
  if (scope === "company-only") return "Saved companies only";
  return scope === "no-web-search" ? "No web searches" : "Broad search";
}

/**
 * The full-board engine stores no scope and is always broad. A saved-company job
 * stored before scopes existed runs no web searches.
 *
 * @param {{ engine?: string, scope?: string }} job
 */
export function jobScopeLabel(job) {
  return scanScopeLabel(job.engine === "portals" ? job.scope ?? "no-web-search" : "broad");
}

/**
 * @param {string | undefined} scope
 */
export function scanScopeDetail(scope) {
  if (scope === "company-only") return "Checks only the companies you saved. Your search queries do not run.";
  return scope === "no-web-search"
    ? "Checks your saved companies, job boards, and the career-ops index. Your search queries do not run."
    : "Checks your saved companies. With the claude CLI it also runs the search_queries in portals.yml, so new employers can show up.";
}

/**
 * @param {number | string} every
 * @param {string} unit minutes, hours, or days
 * @returns {string}
 */
export function scheduleCadenceLabel(every, unit) {
  const count = Number(every);
  const name = String(unit ?? "").toLowerCase().replace(/s$/, "");
  if (!Number.isFinite(count) || count <= 0 || !name) return "On a schedule";
  if (name === "minute") return count === 1 ? "Every minute" : `Every ${count} minutes`;
  if (name === "hour") {
    if (count === 1) return "Hourly";
    if (count === 24) return "Daily";
    return `Every ${count} hours`;
  }
  if (name === "day") {
    if (count === 1) return "Daily";
    if (count === 7) return "Weekly";
    if (count === 14) return "Every 2 weeks";
    return `Every ${count} days`;
  }
  if (name === "week") return count === 1 ? "Weekly" : `Every ${count} weeks`;
  return `Every ${count} ${name}${count === 1 ? "" : "s"}`;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * @param {number[] | undefined} weekdays 0 = Sunday; absent or empty = every day
 * @returns {string} "" for every day
 */
export function scheduleWeekdaysLabel(weekdays) {
  if (!Array.isArray(weekdays) || !weekdays.length || weekdays.length >= 7) return "";
  const days = [...new Set(weekdays)].sort((a, b) => a - b);
  if (days.join() === "1,2,3,4,5") return "Mon-Fri";
  if (days.join() === "0,6") return "Weekends";
  return days.map((day) => DAY_NAMES[day]).filter(Boolean).join(", ");
}
