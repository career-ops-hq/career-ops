import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { removeReportFile, reportLeftMessage, reportPathInRoot, reportRemovalDecision } from "../../src/lib/orphan-report.mjs";

function dataRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-report-"));
  fs.mkdirSync(path.join(root, "reports"));
  return root;
}

test("removes the report a deleted row left behind", () => {
  const root = dataRoot();
  const file = path.join(root, "reports", "042-beta.md");
  fs.writeFileSync(file, "# Beta\n");
  assert.deepEqual(removeReportFile(root, "reports/042-beta.md"), { removed: true, path: file });
  assert.equal(fs.existsSync(file), false, "the report file is gone");
});

test("a leading ../ from the tracker cell still resolves inside reports", () => {
  const root = dataRoot();
  const file = path.join(root, "reports", "042-beta.md");
  fs.writeFileSync(file, "# Beta\n");
  assert.equal(reportPathInRoot(root, "../reports/042-beta.md"), file);
  assert.equal(removeReportFile(root, "../reports/042-beta.md").removed, true);
});

test("refuses a path that escapes the reports directory, and unlinks nothing", () => {
  const root = dataRoot();
  const outside = path.join(root, "cv.md");
  fs.writeFileSync(outside, "# CV\n");
  let called = 0;
  const unlink = () => {
    called++;
  };
  for (const report of ["../cv.md", "/etc/passwd", "reports/../../cv.md"]) {
    assert.equal(reportPathInRoot(root, report), null, `${report} is refused`);
    assert.deepEqual(removeReportFile(root, report, { unlink }), { removed: false, reason: "outside-reports" });
  }
  assert.equal(called, 0, "no unlink ran for a refused path");
  assert.equal(fs.existsSync(outside), true, "the file outside reports is untouched");
});

test("refuses anything that is not a markdown report", () => {
  const root = dataRoot();
  fs.writeFileSync(path.join(root, "reports", "042-beta.pdf"), "%PDF-1.4\n");
  assert.deepEqual(removeReportFile(root, "reports/042-beta.pdf"), { removed: false, reason: "outside-reports" });
  assert.equal(fs.existsSync(path.join(root, "reports/042-beta.pdf")), true);
});

test("a report that is already gone is reported, not thrown", () => {
  const root = dataRoot();
  assert.deepEqual(removeReportFile(root, "reports/042-beta.md"), { removed: false, reason: "missing" });
});

test("a failed unlink is reported, not thrown", () => {
  const root = dataRoot();
  fs.writeFileSync(path.join(root, "reports", "042-beta.md"), "# Beta\n");
  const unlink = () => {
    const error = new Error("EBUSY: resource busy or locked");
    error.code = "EBUSY";
    throw error;
  };
  assert.deepEqual(removeReportFile(root, "reports/042-beta.md", { unlink }), { removed: false, reason: "unlink-failed" });
});

test("refuses a report reached through a symlinked folder that leads out of reports", () => {
  const root = dataRoot();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-outside-"));
  const victim = path.join(outside, "victim.md");
  fs.writeFileSync(victim, "# Not a report\n");
  fs.symlinkSync(outside, path.join(root, "reports", "linked"));
  assert.equal(reportPathInRoot(root, "reports/linked/victim.md") !== null, true, "the lexical check alone lets it through");
  assert.deepEqual(removeReportFile(root, "reports/linked/victim.md"), { removed: false, reason: "outside-reports" });
  assert.equal(fs.existsSync(victim), true, "the file outside reports is untouched");
});

test("a reports/ folder that is itself a symlink keeps working", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-linked-"));
  const real = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-real-"));
  const file = path.join(real, "042-beta.md");
  fs.writeFileSync(file, "# Beta\n");
  fs.symlinkSync(real, path.join(root, "reports"));
  assert.equal(removeReportFile(root, "reports/042-beta.md").removed, true);
  assert.equal(fs.existsSync(file), false, "the report inside the linked folder is gone");
});

test("each partial-removal reason gets its own sentence, and none asks for a retry", () => {
  const missing = reportLeftMessage("missing");
  const changed = reportLeftMessage("changed");
  const failed = reportLeftMessage("unlink-failed");
  assert.equal(new Set([missing, changed, failed]).size, 3, "the three reasons read differently");
  for (const message of [missing, changed, failed]) {
    assert.match(message, /^Application #\{n\} was removed/, "the row is reported as gone");
    assert.match(message, /\{file\}/, "the report is named");
    assert.doesNotMatch(message, /try again|retry/i, "a completed delete is never offered again");
  }
  assert.match(missing, /already gone/);
  assert.match(changed, /changed while you were confirming/);
  assert.match(failed, /could not be deleted/);
  assert.equal(reportLeftMessage("something else"), failed, "an unknown reason falls back to the generic sentence");
});

test("only a boolean true asks for the report, and only for the one previewed", () => {
  const orphan = "reports/042-beta.md";
  assert.equal(reportRemovalDecision({ orphan, previewed: orphan, deleteReport: "false" }), null, 'the string "false" asks for nothing');
  assert.equal(reportRemovalDecision({ orphan, previewed: orphan, deleteReport: "true" }), null, 'the string "true" is not the boolean either');
  assert.equal(reportRemovalDecision({ orphan, previewed: orphan, deleteReport: 1 }), null);
  assert.equal(reportRemovalDecision({ orphan: null, previewed: orphan, deleteReport: true }), null, "no report named, nothing to remove");
  assert.deepEqual(reportRemovalDecision({ orphan, previewed: "../reports/042-beta.md", deleteReport: true }), { remove: true });
  assert.deepEqual(reportRemovalDecision({ orphan, previewed: orphan, deleteReport: true }), { remove: true });
  assert.deepEqual(reportRemovalDecision({ orphan, previewed: "reports/041-other.md", deleteReport: true }), { remove: false, reason: "changed" });
  assert.deepEqual(reportRemovalDecision({ orphan, previewed: undefined, deleteReport: true }), { remove: false, reason: "changed" }, "an unbound request is refused");
});
