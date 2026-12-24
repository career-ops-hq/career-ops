import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteOutcome, otherReportsMessage, reportLeftMessage } from "../../src/lib/report-left-message.mjs";

const REASONS = ["missing", "changed", "in-use", "no-permission", "outside-reports", "tracker-unreadable", "unlink-failed"];

test("every partial-removal reason gets its own sentence, and none asks for a retry", () => {
  const messages = REASONS.map(reportLeftMessage);
  assert.equal(new Set(messages).size, REASONS.length, "no two reasons read the same");
  for (const message of messages) {
    assert.match(message, /^Application #\{n\} was removed/, "the row is reported as gone");
    assert.match(message, /\{file\}/, "the report is named");
    assert.doesNotMatch(message, /try again|retry/i, "a completed delete is never offered again");
  }
  assert.match(reportLeftMessage("missing"), /already gone/);
  assert.match(reportLeftMessage("changed"), /changed while you were confirming/);
  assert.match(reportLeftMessage("in-use"), /still linked from another row/);
  assert.match(reportLeftMessage("no-permission"), /not writable/);
  assert.match(reportLeftMessage("tracker-unreadable"), /could not be read afterwards/);
});

test("an unknown reason falls back to the generic sentence", () => {
  assert.equal(reportLeftMessage("something else"), reportLeftMessage("unlink-failed"));
  assert.equal(reportLeftMessage(undefined), reportLeftMessage("unlink-failed"));
  assert.equal(reportLeftMessage({ toString: null }), reportLeftMessage("unlink-failed"), "a non-string reason does not throw");
});

test("the module has no Node imports, so a client component can import it", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const source = fs.readFileSync(path.join(import.meta.dirname, "../../src/lib/report-left-message.mjs"), "utf8");
  assert.doesNotMatch(source, /^import /m, "no imports at all, so no node:fs can ride along");
});

test("more than one kept report gets the plural sentence, and one keeps the reason's own", () => {
  const plural = reportLeftMessage("in-use", ["reports/044-acme.md", "reports/002-acme.md"]);
  assert.equal(plural, "Application #{n} was removed. These reports were kept: {file}.");
  assert.equal(reportLeftMessage("in-use", ["reports/044-acme.md"]), reportLeftMessage("in-use"), "one file reads exactly as before");
  assert.equal(reportLeftMessage("in-use", []), reportLeftMessage("in-use"));
  assert.equal(reportLeftMessage("in-use", "not an array"), reportLeftMessage("in-use"), "a non-array is ignored");
});

test("an unticked box leaves for the pipeline, whatever stayed on disk", () => {
  assert.deepEqual(deleteOutcome({ removeReport: false, reportRemoved: false, reportsKept: ["reports/044-acme.md"] }), { navigate: true });
  assert.deepEqual(deleteOutcome({ removeReport: false, reportRemoved: false, reportsKept: [], orphan: "reports/044-acme.md" }), { navigate: true });
});

test("a ticked box that kept the report says why, and a report that merely stayed gets the neutral sentence", () => {
  assert.deepEqual(
    deleteOutcome({ removeReport: true, reportRemoved: false, reportRemoveReason: "in-use", reportsKept: ["reports/044-acme.md"], orphan: "reports/044-acme.md" }),
    { panel: { reason: "in-use", files: ["reports/044-acme.md"], others: [] } },
  );
  assert.deepEqual(
    deleteOutcome({ removeReport: true, reportRemoved: false, orphan: "reports/044-acme.md" }),
    { panel: { reason: "unlink-failed", files: ["reports/044-acme.md"], others: [] } },
    "no reason from the route falls back to the generic one",
  );
  assert.deepEqual(
    deleteOutcome({ removeReport: true, reportRemoved: true, reportsKept: ["reports/002-acme.md"], orphan: "reports/044-acme.md" }),
    { panel: { reason: "kept-others", files: ["reports/002-acme.md"], others: [] } },
    "nothing failed, so the neutral sentence is used",
  );
  assert.deepEqual(deleteOutcome({ removeReport: true, reportRemoved: true, reportsKept: [], orphan: "reports/044-acme.md" }), { navigate: true });
});

test("the reason names the report that was asked for, and the other reports get their own sentence", () => {
  const outcome = deleteOutcome({
    removeReport: true,
    reportRemoved: false,
    reportRemoveReason: "in-use",
    reportsKept: ["reports/044-acme.md", "reports/002-acme.md"],
    orphan: "reports/044-acme.md",
  });
  assert.deepEqual(outcome, { panel: { reason: "in-use", files: ["reports/044-acme.md"], others: ["reports/002-acme.md"] } });
  assert.match(reportLeftMessage(outcome.panel.reason, outcome.panel.files), /still linked from another row/, "the reason is about the file it happened to");
  assert.match(reportLeftMessage(outcome.panel.reason, outcome.panel.files), /\{file\}/);
  assert.equal(otherReportsMessage(), "Other reports from this row are still on disk: {file}.");
  assert.doesNotMatch(otherReportsMessage(), /removed|deleted/, "the secondary sentence reports no failure");
});

test("two links in one Report cell reach the panel as one real file", async () => {
  // From the script's line to the sentence the panel shows: the cell holds two
  // links, so the dialog must ask about a file that exists rather than a joined
  // path that names none.
  const { parseOrphanReport } = await import("../../src/lib/tracker-delete-output.mjs");
  const line = "Note: report file may now be orphaned — [1](../reports/001-acme.md) [2](../reports/002-acme.md)";
  const orphan = parseOrphanReport(line);
  assert.equal(orphan, "reports/001-acme.md");

  const outcome = deleteOutcome({ removeReport: true, reportRemoved: false, reportRemoveReason: "in-use", reportsKept: [orphan], orphan });
  assert.ok("panel" in outcome, "the panel is shown, not the pipeline");
  // The sentence is an i18n key with {file}; the panel fills it with these.
  assert.deepEqual(outcome.panel.files, ["reports/001-acme.md"], "the panel names the file that exists");
  assert.deepEqual(outcome.panel.others, [], "nothing else is claimed as kept");
  assert.match(reportLeftMessage(outcome.panel.reason, outcome.panel.files), /\{file\}/);
});
