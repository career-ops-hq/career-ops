// @ts-check
// Job.postedAt for a source that prints the day a posting went up, not a time.
//
// scan.mjs stores the UTC day of postedAt, and --since and --posted-after
// compare it with UTC midnights. Date.parse reads "2026-12-24" at that
// midnight, but "December 24, 2026" and "2026-12-24T00:00:00" at the scanning
// machine's, and a feed's "2026-12-24T00:00:00+01:00" at the feed's. East of
// UTC both are still the day before.

const DAY_MS = 86_400_000;

// The zone after a clock time: "Z", "GMT", "+01:00", "+0100".
const ZONE_RE = /(:\d\d(?:\.\d{1,9})?)\s*(?:Z|GMT|UTC|[+-]\d\d:?\d\d)$/i;

/**
 * @param {number} instant
 * @param {string} printed - The same moment as the source prints it, without its zone.
 * @returns {number} The instant, or the UTC midnight of its day if that is later.
 */
function notBeforeItsDay(instant, printed) {
  const inUtc = Date.parse(printed + (/[ap]m$/i.test(printed) ? ' UTC' : 'Z'));
  return inUtc % DAY_MS === 0 ? Math.max(instant, inUtc) : instant;
}

/**
 * Epoch ms of a posting date as a source prints it: what Date.parse reads, but
 * never earlier than the day's UTC midnight when the text names a day (no clock
 * time, or 00:00 in its own zone). A midnight west of UTC is later and already
 * on the right day, so it stays: max_posting_age_days sees no posting as older.
 *
 * @param {unknown} value
 * @returns {number | undefined} undefined when the text is not a date
 */
export function postedDateMs(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  const instant = Date.parse(text);
  if (Number.isNaN(instant)) return undefined;
  return notBeforeItsDay(instant, text.replace(ZONE_RE, '$1'));
}

/**
 * The same for a source that gives the instant of its midnight and names the
 * time zone.
 *
 * @param {number} instant
 * @param {unknown} timeZone
 * @returns {number}
 */
export function postedMidnightMs(instant, timeZone) {
  // sv-SE prints "2026-12-24 00:00:00" and leaves the milliseconds out.
  if (typeof timeZone !== 'string' || instant % 1000 !== 0) return instant;
  try {
    return notBeforeItsDay(instant, new Date(instant).toLocaleString('sv-SE', { timeZone }));
  } catch {
    return instant; // Node knows no such zone.
  }
}
