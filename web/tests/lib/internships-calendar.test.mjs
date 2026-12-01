import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addLocalDays,
  formatLocalDate,
  getUpcomingEvents,
  localDaysUntil,
} from "../../src/lib/internships-calendar.mjs";

function withTimezone(tz, fn) {
  const saved = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

test("Asia/Kolkata early-morning local time uses local day, not previous UTC day", () => {
  withTimezone("Asia/Kolkata", () => {
    // 01:00 IST on Dec 2 is 19:30 UTC on Dec 1
    const now = new Date("2026-12-02T01:00:00+05:30");
    assert.equal(formatLocalDate(now), "2026-12-02");
    assert.equal(addLocalDays(now, 14), "2026-12-16");

    const events = [
      { id: "past-utc-today", date: "2026-12-01" },
      { id: "due-today", date: "2026-12-02" },
      { id: "day-14", date: "2026-12-16" },
      { id: "day-15", date: "2026-12-17" },
    ];

    const upcoming = getUpcomingEvents(events, now, 14);
    assert.deepEqual(
      upcoming.map((e) => ({ id: e.id, daysAway: e.daysAway })),
      [
        { id: "due-today", daysAway: 0 },
        { id: "day-14", daysAway: 14 },
      ],
    );
  });
});

test("America/Los_Angeles late-evening local time uses local day, not next UTC day", () => {
  withTimezone("America/Los_Angeles", () => {
    // 20:00 PST on Dec 1 is 04:00 UTC on Dec 2
    const now = new Date("2026-12-01T20:00:00-08:00");
    assert.equal(formatLocalDate(now), "2026-12-01");
    assert.equal(addLocalDays(now, 14), "2026-12-15");

    const events = [
      { id: "due-today", date: "2026-12-01" },
      { id: "day-14", date: "2026-12-15" },
      { id: "day-15-utc-14", date: "2026-12-16" },
    ];

    const upcoming = getUpcomingEvents(events, now, 14);
    assert.deepEqual(
      upcoming.map((e) => ({ id: e.id, daysAway: e.daysAway })),
      [
        { id: "due-today", daysAway: 0 },
        { id: "day-14", daysAway: 14 },
      ],
    );
  });
});

test("localDaysUntil computes whole-day deltas independent of time of day", () => {
  assert.equal(localDaysUntil("2026-12-01", "2026-12-01"), 0);
  assert.equal(localDaysUntil("2026-12-01", "2026-12-02"), 1);
  assert.equal(localDaysUntil("2026-12-01", "2026-12-15"), 14);
});
