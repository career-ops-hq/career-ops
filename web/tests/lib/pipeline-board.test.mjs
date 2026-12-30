import { test } from "node:test";
import assert from "node:assert/strict";
import { groupApplicationsByStatus, isClosedStatus, pipelineViewMode, shownTab, timelineApplications } from "../../src/lib/pipeline-board.mjs";

const CANONICAL = ["Evaluated", "Applied", "Responded", "Assessment", "Interview", "Offer", "Rejected", "Discarded", "SKIP"];

test("groupApplicationsByStatus maps status aliases and dated statuses cleanly while keeping custom/blank in Other", () => {
  const apps = [
    { n: "1", status: "Applied" },
    { n: "2", status: "screening" },
    { n: "3", status: "On Hold" },
    { n: "4", status: "" },
    { n: "5", status: "interview" },
    { n: "6", status: "Aplicado 2026-08-20" },
    { n: "7", status: "**Interview** 2026-09-01" },
  ];
  const columns = groupApplicationsByStatus(apps, CANONICAL);
  const applied = columns.find((c) => c.stage === "Applied");
  const assessment = columns.find((c) => c.stage === "Assessment");
  const interview = columns.find((c) => c.stage === "Interview");
  const other = columns.find((c) => c.stage === "Other");
  assert.deepEqual(applied?.apps.map((a) => a.n), ["1", "6"]);
  assert.deepEqual(assessment?.apps.map((a) => a.n), ["2"]);
  assert.deepEqual(interview?.apps.map((a) => a.n), ["5", "7"]);
  assert.ok(other && other.isOther);
  assert.deepEqual(other.apps.map((a) => a.n), ["3", "4"]);

  const totalRendered = columns.reduce((sum, col) => sum + col.apps.length, 0);
  assert.equal(totalRendered, apps.length);
});

test("groupApplicationsByStatus omits Other column when every row is canonical", () => {
  const columns = groupApplicationsByStatus([{ n: "1", status: "Evaluated" }], CANONICAL);
  assert.equal(columns.some((c) => c.stage === "Other"), false);
});

test("timelineApplications sorts newest first using appliedDate then evaluation date", () => {
  const ordered = timelineApplications([
    { n: "1", date: "2026-01-01" },
    { n: "2", date: "2026-01-02", appliedDate: "2026-03-01" },
    { n: "3", date: "2026-02-01" },
    { n: "4" },
  ]);
  assert.deepEqual(ordered.map((a) => a.n), ["2", "3", "1", "4"]);
});

test("groupApplicationsByStatus puts every ending in one Closed column, in the order given", () => {
  const states = ["Evaluated", "Offer", "Rejected", "Timeout", "Offline", "Discarded", "SKIP"];
  const columns = groupApplicationsByStatus([
    { n: "1", status: "SKIP" },
    { n: "2", status: "Rejected" },
    { n: "3", status: "Evaluated" },
    { n: "4", status: "Offline" },
    { n: "5", status: "discarded 2026-09-01" },
    { n: "6", status: "Timeout" },
    { n: "7", status: "On Hold" },
  ], states);
  assert.deepEqual(columns.map((c) => c.stage), ["Evaluated", "Offer", "Closed", "Other"]);
  const closed = columns.find((c) => c.isClosed);
  assert.equal(closed?.stage, "Closed");
  assert.deepEqual(closed.apps.map((a) => a.n), ["1", "2", "4", "5", "6"]);
});

test("pipelineViewMode reads ?view= and falls back to the table", () => {
  assert.equal(pipelineViewMode("kanban"), "kanban");
  assert.equal(pipelineViewMode("Timeline"), "timeline");
  assert.equal(pipelineViewMode(["kanban", "timeline"]), "kanban");
  for (const raw of [null, undefined, "", "table", "cards"]) assert.equal(pipelineViewMode(raw), "table");
});

test("shownTab: the board shows every stage, and only the table shows the inbox", () => {
  assert.equal(shownTab("APPLIED", "table"), "APPLIED");
  assert.equal(shownTab("INBOX", "table"), "INBOX");
  assert.equal(shownTab("APPLIED", "kanban"), "ALL");
  assert.equal(shownTab("INBOX", "kanban"), "ALL");
  assert.equal(shownTab("APPLIED", "timeline"), "APPLIED");
  assert.equal(shownTab("INBOX", "timeline"), "ALL");
});

test("isClosedStatus names the rows the Closed column holds", () => {
  for (const status of ["Rejected", "Timeout", "Offline", "Discarded 2026-09-01", "SKIP"]) assert.equal(isClosedStatus(status), true, status);
  for (const status of ["Evaluated", "Applied", "On Hold", ""]) assert.equal(isClosedStatus(status), false, status);
});
