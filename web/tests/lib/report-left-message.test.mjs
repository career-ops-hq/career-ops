import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteOutcome, reportLeftMessage } from "../../src/lib/report-left-message.mjs";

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
    deleteOutcome({ removeReport: true, reportRemoved: false, reportRemoveReason: "in-use", reportsKept: ["reports/044-acme.md"] }),
    { panel: { reason: "in-use", files: ["reports/044-acme.md"] } },
  );
  assert.deepEqual(
    deleteOutcome({ removeReport: true, reportRemoved: false, orphan: "reports/044-acme.md" }),
    { panel: { reason: "unlink-failed", files: ["reports/044-acme.md"] } },
    "no reason from the route falls back to the generic one",
  );
  assert.deepEqual(
    deleteOutcome({ removeReport: true, reportRemoved: true, reportsKept: ["reports/002-acme.md"] }),
    { panel: { reason: "kept-others", files: ["reports/002-acme.md"] } },
    "nothing failed, so the neutral sentence is used",
  );
  assert.match(reportLeftMessage("kept-others"), /its report was deleted/);
  assert.deepEqual(deleteOutcome({ removeReport: true, reportRemoved: true, reportsKept: [] }), { navigate: true });
});
