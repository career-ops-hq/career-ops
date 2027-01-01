import assert from "node:assert/strict";
import { test } from "node:test";
import { cadenceReachesWeekdays, cleanEvery, cleanWeekdays, localWeekday, nextScheduledRun } from "../../src/lib/scheduled-cadence.mjs";

test("a daily schedule keeps the saved first run during a repeated local hour", () => {
  const timezone = "America/New_York";
  const startAt = "2026-11-01T06:30:00.000Z";
  const betweenOccurrences = Date.parse("2026-11-01T05:45:00Z");
  assert.equal(nextScheduledRun(startAt, 1, "days", betweenOccurrences, timezone), startAt);
  assert.equal(nextScheduledRun(startAt, 1, "days", Date.parse(startAt), timezone),
    "2026-11-02T06:30:00.000Z");
});

test("daily recurrence keeps local wall time after the time-zone offset changes", () => {
  const startAt = "2026-10-31T13:00:00.000Z";
  assert.equal(nextScheduledRun(startAt, 1, "days", Date.parse(startAt), "America/New_York"),
    "2026-11-01T14:00:00.000Z");
});

test("a nonexistent daily wall time moves forward by the local clock change", () => {
  for (const [zone, start, now, expected] of [
    ["Europe/Berlin", "2026-03-28T01:30Z", "2026-03-29T00:45Z", "2026-03-29T01:30:00.000Z"],
    ["America/New_York", "2026-03-07T07:30Z", "2026-03-08T05:00Z", "2026-03-08T07:30:00.000Z"],
    ["Australia/Sydney", "2026-10-02T16:30Z", "2026-10-03T13:00Z", "2026-10-03T16:30:00.000Z"],
    ["Australia/Lord_Howe", "2026-10-02T15:45Z", "2026-10-03T13:00Z", "2026-10-03T15:45:00.000Z"],
  ]) {
    assert.equal(nextScheduledRun(start, 1, "days", Date.parse(now), zone), expected, zone);
  }
  assert.equal(nextScheduledRun("2026-03-28T01:30Z", 1, "days",
    Date.parse("2026-03-29T01:30Z"), "Europe/Berlin"), "2026-03-30T00:30:00.000Z");
});

test("an ambiguous daily recurrence uses the first occurrence", () => {
  const start = "2026-10-24T00:30Z";
  const timezone = "Europe/Berlin";
  assert.equal(nextScheduledRun(start, 1, "days", Date.parse("2026-10-25T00:00Z"), timezone),
    "2026-10-25T00:30:00.000Z");
  assert.equal(nextScheduledRun(start, 1, "days", Date.parse("2026-10-25T00:30Z"), timezone),
    "2026-10-26T01:30:00.000Z");
});

const WEEKDAYS = [1, 2, 3, 4, 5];

test("a weekday schedule skips the weekend on the job's own calendar", () => {
  const zone = "America/Chicago";
  // Friday 2026-12-04 06:00 CST.
  const startAt = "2026-12-04T12:00:00.000Z";
  assert.equal(nextScheduledRun(startAt, 1, "days", Date.parse(startAt), zone, WEEKDAYS), "2026-12-07T12:00:00.000Z");
  assert.equal(nextScheduledRun(startAt, 1, "days", Date.parse(startAt), zone), "2026-12-05T12:00:00.000Z");
  // 18:00 CST Friday is already Saturday in UTC; the local day decides.
  const evening = "2026-12-05T00:00:00.000Z";
  assert.equal(localWeekday(Date.parse(evening), zone), 5);
  assert.equal(nextScheduledRun(evening, 1, "days", Date.parse(evening) - 1, zone, WEEKDAYS), evening);
  assert.equal(nextScheduledRun(evening, 1, "days", Date.parse(evening), zone, WEEKDAYS), "2026-12-08T00:00:00.000Z");
});

test("an hourly weekday schedule resumes at the first allowed hour", () => {
  const startAt = "2026-12-04T00:00:00.000Z";
  assert.equal(nextScheduledRun(startAt, 12, "hours", Date.parse("2026-12-05T01:00:00Z"), "UTC", WEEKDAYS), "2026-12-07T00:00:00.000Z");
  assert.equal(nextScheduledRun(startAt, 15, "minutes", Date.parse("2026-12-05T01:00:00Z"), "UTC", [1]), "2026-12-07T00:00:00.000Z");
});

test("a weekday schedule keeps local wall time across a DST change", () => {
  // Friday 2026-10-30 06:00 CDT; the clocks fall back on Sunday 2026-11-01.
  const startAt = "2026-10-30T11:00:00.000Z";
  assert.equal(nextScheduledRun(startAt, 1, "days", Date.parse(startAt), "America/Chicago", WEEKDAYS), "2026-11-02T12:00:00.000Z");
});

test("stored weekdays are sorted unique days, and every day is stored as none", () => {
  assert.deepEqual(cleanWeekdays([5, 1, 1, "3"]), [1, 3, 5]);
  assert.equal(cleanWeekdays([]), undefined);
  assert.equal(cleanWeekdays([0, 1, 2, 3, 4, 5, 6]), undefined);
  assert.equal(cleanWeekdays(undefined), undefined);
  assert.throws(() => cleanWeekdays([7]), /Invalid weekdays/);
  assert.throws(() => cleanWeekdays("1,2"), /Invalid weekdays/);
});

test("a cadence that never lands on a selected weekday is unreachable", () => {
  const saturday = "2026-12-05T09:00:00.000Z";
  const now = Date.parse("2026-12-05T10:00:00Z");
  assert.equal(localWeekday(Date.parse(saturday), "UTC"), 6);
  assert.equal(cadenceReachesWeekdays(saturday, 7, "days", "UTC", [1], now), false);
  assert.equal(cadenceReachesWeekdays(saturday, 7, "days", "UTC", [1, 6], now), true);
  assert.equal(cadenceReachesWeekdays(saturday, 1, "days", "UTC", [1], now), true);
  assert.equal(cadenceReachesWeekdays(saturday, 7, "days", "UTC", undefined, now), true);
});

test("a long cadence that reaches a selected day only after many skipped runs is still reachable", () => {
  const monday = "2027-01-04T12:00:00.000Z";
  const now = Date.parse(monday);
  assert.equal(cadenceReachesWeekdays(monday, 5039, "minutes", "UTC", [2], now), true);
  const next = nextScheduledRun(monday, 5039, "minutes", now, "UTC", [2]);
  assert.equal(localWeekday(Date.parse(next), "UTC"), 2);
  assert.equal((Date.parse(next) - Date.parse(monday)) / (5039 * 60_000), 2881);

  const start = "2026-12-07T00:00:00.000Z";
  assert.equal(nextScheduledRun(start, 5041, "minutes", Date.parse(start), "UTC", [2]), "2040-09-25T00:00:00.000Z");
});

test("a fixed cadence that only ever lands on skipped days is unreachable", () => {
  const saturday = "2026-12-05T09:00:00.000Z";
  const now = Date.parse("2026-12-05T10:00:00Z");
  assert.equal(cadenceReachesWeekdays(saturday, 168, "hours", "UTC", [1], now), false);
  assert.equal(cadenceReachesWeekdays(saturday, 10_080, "minutes", "UTC", [1], now), false);
  assert.equal(nextScheduledRun(saturday, 168, "hours", now, "UTC", [1]), null);
  assert.equal(cadenceReachesWeekdays(saturday, 84, "hours", "UTC", [2], now), true);
});

test("an omitted cadence keeps the unit's minimum, so a minute job is never faster than 15 minutes", () => {
  assert.equal(cleanEvery(undefined, "minutes", 1), 15);
  assert.equal(cleanEvery(30, "minutes", 1), 30);
  assert.equal(cleanEvery(undefined, "hours", 1), 1);
  assert.equal(cleanEvery(20_000, "days", 1), 10_000);
  assert.throws(() => cleanEvery("soon", "hours", 1), /Invalid cadence/);
});

test("a zone's offset change can bring a weekly cadence onto a selected day months later", () => {
  const start = "2026-10-26T04:30:00.000Z";
  const now = Date.parse("2026-10-27T00:00:00Z");
  const next = nextScheduledRun(start, 168, "hours", now, "America/New_York", [1]);
  assert.equal(next, "2027-03-15T04:30:00.000Z");
  assert.equal(localWeekday(Date.parse(next), "America/New_York"), 1);
  assert.equal(cadenceReachesWeekdays(start, 168, "hours", "America/New_York", [1], now), true);
  assert.equal(cadenceReachesWeekdays(start, 168, "hours", "UTC", [2], now), false);
});
