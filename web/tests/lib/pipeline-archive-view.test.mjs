import test from "node:test";
import assert from "node:assert/strict";
import { activeRows, applyArchiveChange, archivedRows, archivedTabRows, inBatches } from "../../src/lib/pipeline-archive-view.mjs";
import { applicationKey } from "../../src/lib/pipeline-status.mjs";

const row = (n, status = "Evaluated") => ({ n, company: `Co${n}`, role: "PM", date: "2026-11-01", report: `[${n}](reports/${n}.md)`, status });
const r1 = row("1");
const r2 = row("2");
const r3 = row("3", "Applied");
const k1 = applicationKey(r1);
const k2 = applicationKey(r2);

test("applyArchiveChange adds without duplicates and removes", () => {
  assert.deepEqual(applyArchiveChange([k1], { keys: [k1, k2], archived: true }), [k1, k2]);
  assert.deepEqual(applyArchiveChange([k1, k2], { keys: [k1], archived: false }), [k2]);
});

test("activeRows and archivedRows split the list", () => {
  const set = new Set([k1]);
  assert.deepEqual(activeRows([r1, r2, r3], set), [r2, r3]);
  assert.deepEqual(archivedRows([r1, r2, r3], set), [r1]);
});

test("archived badge follows the same closed-posting rule as the table", () => {
  const set = new Set([k1, k2]);
  const hidden = { "1": "posting closed" };
  assert.deepEqual(archivedTabRows([r1, r2, r3], set, hidden, false).map((r) => r.n), ["2"]);
  assert.deepEqual(archivedTabRows([r1, r2, r3], set, hidden, true).map((r) => r.n), ["1", "2"]);
});

test("inBatches splits a selection into API-sized batches", () => {
  assert.deepEqual(inBatches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(inBatches([], 2), []);
});

test("ARCHIVED never counts as an empty stage, so it is never folded away", async () => {
  const { emptyStageTabs } = await import("../../src/lib/pipeline-legend.mjs");
  assert.ok(!emptyStageTabs({}, "ALL").includes("ARCHIVED"));
});
