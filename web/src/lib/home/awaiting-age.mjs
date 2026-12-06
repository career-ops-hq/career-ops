// Age and still-open facts for one "Awaiting your decision" card. Pure: the
// server page reads the files (lib/posting-facts.mjs) and passes the result in.
// No clock and no network here, so the client and server render the same text.

const DAY_MS = 86_400_000;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;

const toUtc = (day) => {
  if (!isoDay.test(String(day ?? ""))) return null;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day ? null : t;
};

/** Whole calendar days from `from` to `today`; null for a bad or future date. */
export function wholeDaysSince(from, today) {
  const a = toUtc(from);
  const b = toUtc(today);
  if (a === null || b === null || a > b) return null;
  return Math.round((b - a) / DAY_MS);
}

// scan.mjs writes posted_at as the UTC day, which is already tomorrow on a US
// evening, so one day ahead of the local `today` still means posted today.
function postedDaysSince(postedAt, today) {
  const days = wholeDaysSince(postedAt, today);
  if (days !== null) return days;
  const a = toUtc(postedAt);
  const b = toUtc(today);
  return a !== null && b !== null && a - b === DAY_MS ? 0 : null;
}

/** Stale-posting threshold when portals.yml sets no max_posting_age_days. */
export const DEFAULT_STALE_AFTER_DAYS = 60;

/** A positive whole number of days, else the default. */
export function staleAfterDays(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_STALE_AFTER_DAYS;
}

/**
 * @param {{firstSeen?: string, postedAt?: string, check?: {result: string, day: string, reason?: string, attempt?: {day: string, reason?: string}}|null}|null|undefined} facts
 * @param {string} today YYYY-MM-DD
 * @param {string} [closesAt] scan-history close day, when the board gave one
 * @param {number} [staleAfter] days after which an open posting is stale
 * @returns {{foundDays: number|null, postedDays: number|null, open: {state: "open"|"closed"|"uncertain"|"unchecked", checkedDays: number|null, reason?: string, latestAttempt?: {reason?: string, checkedDays: number|null}}, stale: boolean, staleAfter: number}}
 */
export function awaitingAge(facts, today, closesAt = "", staleAfter = DEFAULT_STALE_AFTER_DAYS) {
  const check = facts?.check ?? null;
  let checkedDays = check ? wholeDaysSince(check.day, today) : null;
  const pastClose = isoDay.test(closesAt) && closesAt < today;
  let state = "unchecked";
  if (check?.result === "expired") state = "closed";
  else if (pastClose) {
    // The close date decided it, so an earlier open check's age does not apply.
    state = "closed";
    checkedDays = null;
  } else if (check?.result === "active") state = "open";
  else if (check?.result === "uncertain") state = "uncertain";
  const foundDays = wholeDaysSince(facts?.firstSeen, today);
  const postedDays = postedDaysSince(facts?.postedAt, today);
  // The board's date when it gave one; the first sighting is a lower bound otherwise.
  const ageDays = postedDays ?? foundDays;
  const limit = staleAfterDays(staleAfter);
  const open = state === "uncertain" ? { state, checkedDays, reason: check?.reason || "unconfirmed" } : { state, checkedDays };
  if (check?.attempt) open.latestAttempt = { reason: check.attempt.reason, checkedDays: wholeDaysSince(check.attempt.day, today) };
  return { foundDays, postedDays, open, stale: state !== "closed" && ageDays !== null && ageDays > limit, staleAfter: limit };
}

/**
 * Age facts for a list of posting URLs, keyed by URL. `lookup` returns the
 * posting-facts record for a URL, or null.
 *
 * @param {string[]} urls
 * @param {(url: string) => Parameters<typeof awaitingAge>[0]} lookup
 * @param {string} today YYYY-MM-DD
 * @param {number} [staleAfter] days after which an open posting is stale
 */
export function agesByUrl(urls, lookup, today, staleAfter = DEFAULT_STALE_AFTER_DAYS) {
  const out = {};
  for (const url of urls) out[url] = awaitingAge(lookup(url), today, "", staleAfter);
  return out;
}

const ago = (n) => (n === 0 ? "today" : `${n} ${n === 1 ? "day" : "days"} ago`);

export function ageLabels(age) {
  const { foundDays, postedDays, open } = age;
  const checked = open.checkedDays === null ? "earlier" : ago(open.checkedDays);
  const attempt = open.latestAttempt;
  const latest = attempt ? `; latest check uncertain (${String(attempt.reason ?? "unconfirmed").replace(/_/g, " ")}), checked ${attempt.checkedDays === null ? "earlier" : ago(attempt.checkedDays)}` : "";
  return {
    found: foundDays === null ? "Found: unknown" : `Found ${ago(foundDays)}`,
    posted: postedDays === null ? "Posted: unknown" : `Posted ${ago(postedDays)}`,
    open: (
      open.state === "closed" ? (open.checkedDays === null ? "Closed" : `Closed, checked ${ago(open.checkedDays)}`)
      : open.state === "open" ? `Open, checked ${checked}`
      : open.state === "uncertain" ? `Uncertain (${String(open.reason ?? "unconfirmed").replace(/_/g, " ")}), checked ${checked}`
      : "Not checked") + latest,
    stale: age.stale ? `Stale: over ${age.staleAfter} days old` : "",
  };
}
