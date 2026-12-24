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
  const printed = Date.parse(`${text.replace(ZONE_RE, '$1')}Z`);
  return printed % DAY_MS === 0 ? Math.max(instant, printed) : instant;
}
