function intervalMs(every, unit) {
  const amount = Number(every);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (unit === "days") return amount * 86_400_000;
  if (unit === "hours") return amount * 3_600_000;
  if (unit === "minutes") return amount * 60_000;
  return null;
}

function localParts(epochMs, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(epochMs));
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute, second: values.second };
}

function wallAsUtc(parts) {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function localToEpochMs(parts, timezone) {
  const wall = wallAsUtc(parts);
  const offsetAt = (instant) => wallAsUtc(localParts(instant, timezone)) - instant;
  const offsets = new Set([-86_400_000, 0, 86_400_000].map(delta => offsetAt(wall + delta)));
  const candidates = [...offsets].map(offset => wall - offset);
  const matches = candidates.filter(instant => instant + offsetAt(instant) === wall);
  // Use the first occurrence in an overlap. In a gap, the earlier offset
  // yields the later instant and shifts the local target forward by the gap.
  return matches.length ? Math.min(...matches) : Math.max(...candidates);
}

function nextDailyRun(first, every, timezone, nowMs) {
  try {
    const start = localParts(first, timezone);
    // The saved start is an exact instant. Converting its wall time back
    // during a fall-back overlap can select the other occurrence.
    if (first > nowMs) return new Date(first).toISOString();
    const current = localParts(nowMs, timezone);
    const anchor = wallAsUtc(start);
    const localNow = wallAsUtc(current);
    const period = Number(every) * 86_400_000;
    let steps = Math.max(0, Math.floor((localNow - anchor) / period));
    for (;;) {
      const target = new Date(anchor + steps * period);
      const candidate = localToEpochMs({
        ...start,
        year: target.getUTCFullYear(),
        month: target.getUTCMonth() + 1,
        day: target.getUTCDate(),
      }, timezone);
      if (candidate > nowMs) return new Date(candidate).toISOString();
      steps += 1;
    }
  } catch {
    return null;
  }
}

function nextRunAnyDay(first, every, unit, interval, nowMs, timezone) {
  if (unit === "days") return nextDailyRun(first, every, timezone, nowMs);
  if (first > nowMs) return new Date(first).toISOString();
  const steps = Math.floor((nowMs - first) / interval) + 1;
  return new Date(first + steps * interval).toISOString();
}

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Day of the week (0 = Sunday) of an instant, on the job's local calendar. */
export function localWeekday(epochMs, timezone = "UTC") {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short" }).format(new Date(epochMs));
  return WEEKDAY_NAMES.indexOf(name);
}

/**
 * The weekday list a job stores: sorted, unique days 0-6. An empty list or all
 * seven days means every day, stored as undefined.
 * @returns {number[] | undefined}
 */
export function cleanWeekdays(value) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error("Invalid weekdays.");
  const days = [...new Set(value.map(Number))].sort((a, b) => a - b);
  if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error("Invalid weekdays.");
  return days.length && days.length < 7 ? days : undefined;
}

export function onAllowedWeekday(epochMs, timezone, weekdays) {
  if (!Array.isArray(weekdays) || !weekdays.length) return true;
  return weekdays.includes(localWeekday(epochMs, timezone));
}

// A 15-minute cadence crosses a weekend in under 300 steps.
const MAX_SKIPPED_RUNS = 1_000;

/**
 * @param {string} startAt
 * @param {number} every
 * @param {string} unit
 * @param {number} [nowMs]
 * @param {string} [timezone]
 * @param {number[]} [weekdays] days the job may run, 0 = Sunday; absent = every day
 * @returns {string | null}
 */
export function nextScheduledRun(startAt, every, unit, nowMs = Date.now(), timezone = "UTC", weekdays = undefined) {
  const first = Date.parse(startAt);
  const interval = intervalMs(every, unit);
  if (!Number.isFinite(first) || !interval) return null;
  let next = nextRunAnyDay(first, every, unit, interval, nowMs, timezone);
  for (let skipped = 0; next && !onAllowedWeekday(Date.parse(next), timezone, weekdays); skipped += 1) {
    if (skipped >= MAX_SKIPPED_RUNS) return null;
    next = nextRunAnyDay(first, every, unit, interval, Date.parse(next), timezone);
  }
  return next;
}

/** False when no run of the cadence ever falls on a selected weekday. */
export function cadenceReachesWeekdays(startAt, every, unit, timezone, weekdays, nowMs = Date.now()) {
  if (!Array.isArray(weekdays) || !weekdays.length) return true;
  return nextScheduledRun(startAt, every, unit, nowMs, timezone, weekdays) !== null;
}
