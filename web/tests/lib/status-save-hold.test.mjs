// A status save can outlive the virtualized row that started it.
// Run: node --test web/tests/lib/status-save-hold.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { blockedStatusRows, clearHeldSaves, excludeInFlightStatusRows, offscreenStatusFailures, reduceHeldSave, refusedStatusRows } from "../../src/lib/status-save-hold.mjs";

const key = JSON.stringify(["12", "Fixture Beta", "Engineer", "2026-10-02", ""]);

test("a started save remembers the chosen status until it finishes", () => {
  const started = reduceHeldSave(new Map(), { type: "start", key, status: "Applied", n: "12" });
  assert.deepEqual(started.get(key), { phase: "pending", status: "Applied", n: "12" });
  assert.equal(reduceHeldSave(started, { type: "clear", key }).has(key), false);
});

test("a failed save drops the optimistic status and keeps the error", () => {
  const started = reduceHeldSave(new Map(), { type: "start", key, status: "Applied", n: "12" });
  const failed = reduceHeldSave(started, { type: "fail", key, error: "Tracker is locked", n: "12" });
  assert.deepEqual(failed.get(key), { phase: "failed", error: "Tracker is locked", n: "12" });
  assert.equal("status" in failed.get(key), false);
});

test("starting again replaces an earlier error", () => {
  const failed = reduceHeldSave(new Map(), { type: "fail", key, error: "Tracker is locked", n: "12" });
  const started = reduceHeldSave(failed, { type: "start", key, status: "Rejected", n: "12" });
  assert.deepEqual(started.get(key), { phase: "pending", status: "Rejected", n: "12" });
});

test("an unchanged event keeps the same map", () => {
  const started = reduceHeldSave(new Map(), { type: "start", key, status: "Applied", n: "12" });
  assert.equal(reduceHeldSave(started, { type: "start", key, status: "Applied", n: "12" }), started);
  assert.equal(reduceHeldSave(started, { type: "clear", key: "missing" }), started);
});

test("only an unmounted row's failure is repeated above the table", () => {
  const other = JSON.stringify(["11", "Fixture Alpha", "Engineer", "2026-10-02", ""]);
  let holds = new Map();
  holds = reduceHeldSave(holds, { type: "fail", key, error: "Tracker is locked", n: "12" });
  holds = reduceHeldSave(holds, { type: "fail", key: other, error: "Could not save status. Please try again.", n: "11" });
  holds = reduceHeldSave(holds, { type: "start", key: "pending", status: "Applied", n: "13" });
  assert.deepEqual(offscreenStatusFailures(holds, [other]), [
    { key, n: "12", error: "Tracker is locked" },
  ]);
});

test("a bulk save leaves a row alone while that row's own save is still running", () => {
  const other = JSON.stringify(["11", "Fixture Alpha", "Engineer", "2026-10-02", ""]);
  const rows = [
    { n: "12", company: "Fixture Beta", role: "Engineer", date: "2026-10-02", report: "" },
    { n: "11", company: "Fixture Alpha", role: "Engineer", date: "2026-10-02", report: "" },
    { n: "10", company: "Fixture Gamma", role: "Engineer", date: "2026-10-01", report: "" },
  ];
  const keyOf = (row) => JSON.stringify([row.n, row.company, row.role, row.date, row.report]);
  let holds = new Map();
  holds = reduceHeldSave(holds, { type: "start", key, status: "Applied", n: "12" });
  holds = reduceHeldSave(holds, { type: "fail", key: other, error: "Tracker is locked", n: "11" });
  const { write, inFlight } = excludeInFlightStatusRows(rows, holds, keyOf);
  assert.deepEqual(inFlight.map((row) => row.n), ["12"]);
  assert.deepEqual(write.map((row) => row.n), ["11", "10"]);
  const after = clearHeldSaves(holds, [keyOf(write[0]), key]);
  assert.deepEqual(after.get(key), { phase: "pending", status: "Applied", n: "12" });
  assert.equal(after.has(other), false);
});

test("a bulk save clears earlier failures for the rows it saved", () => {
  const other = JSON.stringify(["11", "Fixture Alpha", "Engineer", "2026-10-02", ""]);
  let holds = new Map();
  holds = reduceHeldSave(holds, { type: "fail", key, error: "Tracker is locked", n: "12" });
  holds = reduceHeldSave(holds, { type: "fail", key: other, error: "Tracker is locked", n: "11" });
  const after = clearHeldSaves(holds, [key]);
  assert.equal(after.has(key), false);
  assert.equal(after.has(other), true);
  assert.equal(clearHeldSaves(holds, ["missing"]), holds);
});

test("a status key during another save is refused, unless the row has or is getting that status", () => {
  const keyOf = (row) => row.n;
  const saving = { n: "10", status: "Evaluated" };
  const other = { n: "11", status: "Applied" };
  const running = { status: "Offer", keys: new Set(["10"]), refusedKeys: new Set(), note: "" };
  assert.deepEqual(refusedStatusRows([saving, other], "Rejected", running, keyOf), [saving, other]);
  assert.deepEqual(refusedStatusRows([saving], "Offer", running, keyOf), [], "the running save already writes Offer");
  assert.deepEqual(refusedStatusRows([saving], "Evaluated", running, keyOf), [saving], "the row is about to leave Evaluated");
  assert.deepEqual(refusedStatusRows([other], "Applied", running, keyOf), [], "the row already has that status");
});

test("a status key is refused for a row whose picker is saving, unless it saves that status", () => {
  const keyOf = (row) => row.n;
  const row = { n: "12" };
  const holds = reduceHeldSave(new Map(), { type: "start", key: "12", status: "Offer", n: "12" });
  assert.deepEqual(blockedStatusRows([row], "Offer", holds, keyOf), [], "the picker already saves Offer");
  assert.deepEqual(blockedStatusRows([row], "Rejected", holds, keyOf), [row]);
  assert.deepEqual(holds.get("12"), { phase: "pending", status: "Offer", n: "12" }, "the picker's save stays held");
});

test("a refused key out of view is told apart from a failed save", () => {
  let holds = reduceHeldSave(new Map(), { type: "refuse", key, error: "Offer was not saved for #12", n: "12" });
  assert.deepEqual(offscreenStatusFailures(holds, []), [{ key, n: "12", error: "Offer was not saved for #12", refused: true }]);
  holds = reduceHeldSave(holds, { type: "fail", key, error: "Tracker is locked", n: "12" });
  assert.deepEqual(offscreenStatusFailures(holds, []), [{ key, n: "12", error: "Tracker is locked" }]);
});
