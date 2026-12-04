import assert from "node:assert/strict";
import { test } from "node:test";
import { nextScheduledRun } from "../../src/lib/scheduled-cadence.mjs";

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
