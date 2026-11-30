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
