// The All tab lists active rows only, and closed postings leave the stage tabs.
//
// Run:  node --test tests/lib/pipeline-freshness.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { boardRows, rowHiddenReason, listedRows, tabHidesRows, isHiddenRow } from "../../src/lib/pipeline-freshness.mjs";
import { awaitingAge } from "../../src/lib/home/awaiting-age.mjs";

const TODAY = "2026-11-27";

// A row as the daily liveness sweep leaves it: the posting page stopped
// answering, the sweep moved it Evaluated -> Discarded and stamped the note,
// and the All tab still listed it among the open roles.
const ROW_10 = {
  n: "10",
  status: "Discarded",
  notes: "Re-eval 2026-09-25 (3.3→3.8); posting closed 2026-11-26",
};
const OPEN = { n: "11", status: "Evaluated", notes: "" };

test("a row the liveness sweep closed is hidden from the All tab", () => {
  const age = awaitingAge({ firstSeen: "2026-08-23", postedAt: "2026-08-20", check: null }, TODAY);
  assert.equal(rowHiddenReason(ROW_10, age), "closed");
  const hidden = { [ROW_10.n]: rowHiddenReason(ROW_10, age) };
  assert.deepEqual(listedRows([ROW_10, OPEN], hidden, "ALL", false).map((r) => r.n), ["11"]);
});

test("the All tab leaves out Skip and Discarded rows even when not closed", () => {
  const rows = [OPEN, { n: "12", status: "SKIP" }, { n: "13", status: "Discarded" }, { n: "14", status: "Applied" }];
  assert.deepEqual(listedRows(rows, {}, "ALL", false).map((r) => r.n), ["11", "14"]);
});

test("an expired liveness verdict hides an Evaluated row from its stage tab", () => {
  const age = awaitingAge({ firstSeen: "2026-11-20", postedAt: "", check: { result: "expired", day: "2026-11-26" } }, TODAY);
  assert.equal(rowHiddenReason(OPEN, age), "closed");
  assert.deepEqual(listedRows([OPEN], { 11: "closed" }, "EVALUATED", false), []);
});

test("a past close date hides the row", () => {
  const age = awaitingAge({ firstSeen: "2026-11-01", postedAt: "" }, TODAY, "2026-11-25");
  assert.equal(rowHiddenReason(OPEN, age), "closed");
});

test("an old posting that is still open is not hidden", () => {
  const age = awaitingAge({ firstSeen: "2026-05-01", postedAt: "2026-04-15", check: { result: "active", day: TODAY } }, TODAY);
  assert.equal(rowHiddenReason(OPEN, age), null);
  assert.equal(rowHiddenReason(OPEN, awaitingAge(null, TODAY)), null);
});

test("applied and later rows are never hidden as closed", () => {
  const age = awaitingAge({ firstSeen: "2026-06-01", postedAt: "", check: { result: "expired", day: TODAY } }, TODAY);
  for (const status of ["Applied", "Responded", "Interview", "Offer", "Rejected"]) {
    assert.equal(rowHiddenReason({ status, notes: "posting closed 2026-11-26" }, age), null, status);
  }
});

test("the Discarded and Skip tabs and the toggle list every row", () => {
  const rows = [ROW_10, OPEN, { n: "12", status: "SKIP" }];
  const hidden = { 10: "closed" };
  assert.equal(tabHidesRows("ALL"), true);
  assert.equal(tabHidesRows("EVALUATED"), true);
  assert.equal(listedRows(rows, hidden, "DISCARDED", false).length, 3);
  assert.equal(listedRows(rows, hidden, "SKIP", false).length, 3);
  assert.equal(listedRows(rows, hidden, "ALL", true).length, 3);
});

test("a row saved as Applied after it was hidden is listed and not counted as hidden", () => {
  const saved = { n: "11", status: "Applied", notes: "" };
  const hidden = { 11: "closed" };
  assert.equal(isHiddenRow(saved, hidden), false);
  assert.deepEqual(listedRows([saved], hidden, "ALL", false).map((r) => r.n), ["11"]);
  assert.equal(isHiddenRow({ ...saved, status: "Evaluated" }, hidden), true);
  assert.deepEqual(listedRows([{ ...saved, status: "Evaluated" }], hidden, "ALL", false), []);
});

test("the board lists skipped and discarded rows, and hides an open decision whose posting closed", () => {
  const rows = [
    { n: "1", status: "Evaluated" },
    { n: "2", status: "Discarded" },
    { n: "3", status: "SKIP" },
    { n: "4", status: "Speculative" },
    { n: "5", status: "Applied" },
  ];
  const hidden = { 1: "closed", 2: "closed", 4: "closed", 5: "closed" };
  assert.deepEqual(boardRows(rows, hidden, false).map((r) => r.n), ["2", "3", "5"]);
  assert.deepEqual(boardRows(rows, hidden, true), rows);
});
