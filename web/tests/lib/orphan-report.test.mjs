import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { keptReportFiles, removeReportFile, reportInUse, reportLinksInRow, reportPathInRoot, reportRemovalDecision, trackerUnreadable } from "../../src/lib/orphan-report.mjs";

function dataRoot() {
  // realpath: on macOS the temp folder is a link and paths start with /private.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-report-")));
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
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-outside-")));
  const victim = path.join(outside, "victim.md");
  fs.writeFileSync(victim, "# Not a report\n");
  fs.symlinkSync(outside, path.join(root, "reports", "linked"));
  assert.equal(reportPathInRoot(root, "reports/linked/victim.md") !== null, true, "the lexical check alone lets it through");
  assert.deepEqual(removeReportFile(root, "reports/linked/victim.md"), { removed: false, reason: "outside-reports" });
  assert.equal(fs.existsSync(victim), true, "the file outside reports is untouched");
});

test("a reports/ folder that is itself a symlink keeps working", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-linked-")));
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-real-")));
  const file = path.join(real, "042-beta.md");
  fs.writeFileSync(file, "# Beta\n");
  fs.symlinkSync(real, path.join(root, "reports"));
  assert.equal(removeReportFile(root, "reports/042-beta.md").removed, true);
  assert.equal(fs.existsSync(file), false, "the report inside the linked folder is gone");
});

test("a report that is itself a link is removed as the link, and the file it points at stays", () => {
  const root = dataRoot();
  const original = path.join(root, "reports", "original.pdf");
  fs.writeFileSync(original, "%PDF-1.4\n");
  const alias = path.join(root, "reports", "alias.md");
  fs.symlinkSync(original, alias);
  assert.equal(removeReportFile(root, "reports/alias.md").removed, true);
  assert.equal(fs.existsSync(alias), false, "the link is gone");
  assert.equal(fs.existsSync(original), true, "the file it pointed at is untouched");
});

test("a value that is not a string is refused, not coerced", () => {
  const root = dataRoot();
  for (const report of [{ toString: null }, 42, null, undefined, ["reports/042-beta.md"]]) {
    assert.equal(reportPathInRoot(root, report), null, `${JSON.stringify(report)} is not a path`);
    assert.deepEqual(removeReportFile(root, report), { removed: false, reason: "outside-reports" });
  }
  assert.equal(reportRemovalDecision({ orphan: { toString: null }, previewed: { toString: null }, deleteReport: true }), null);
});

test("a permission failure is its own reason, not already-gone", () => {
  const root = dataRoot();
  fs.writeFileSync(path.join(root, "reports", "042-beta.md"), "# Beta\n");
  const denied = (code) => {
    const error = new Error(`${code}: permission denied`);
    error.code = code;
    throw error;
  };
  const lstat = () => denied("EACCES");
  assert.deepEqual(removeReportFile(root, "reports/042-beta.md", { lstat }), { removed: false, reason: "no-permission" });
  const unlink = () => denied("EPERM");
  assert.deepEqual(removeReportFile(root, "reports/042-beta.md", { unlink }), { removed: false, reason: "no-permission" });
  assert.equal(fs.existsSync(path.join(root, "reports", "042-beta.md")), true);
});

test("a report another row still links is left in place", () => {
  const markdown = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 43 | 2026-10-02 | Beta | Designer | 3.8/5 | Applied | — | [43](../reports/042-beta.md) | same report |",
    "| 44 | 2026-10-02 | Gamma | Analyst | 3.6/5 | Evaluated | — | | |",
  ].join("\n");
  assert.equal(reportInUse(markdown, "reports/042-beta.md", "/data"), true, "the other row links it");
  assert.equal(reportInUse(markdown, "../reports/042-beta.md", "/data"), true, "the leading ../ does not change that");
  assert.equal(reportInUse(markdown, "reports/./042-beta.md", "/data"), true, "a ./ in the cell is the same file");
  assert.equal(reportInUse(markdown, "reports/041-other.md", "/data"), false);
  assert.equal(reportInUse("", "reports/042-beta.md", "/data"), false);
  assert.equal(reportInUse(null, "reports/042-beta.md", "/data"), false);
  assert.equal(reportInUse(markdown, { toString: null }, "/data"), false);
});

test("a report whose name has parentheses is still matched by another row", () => {
  const markdown = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 44 | 2026-10-02 | Acme | Designer | 3.8/5 | Applied | — | [44](../reports/001-acme-(berlin).md) | shared |",
  ].join("\n");
  assert.equal(reportInUse(markdown, "reports/001-acme-(berlin).md", "/data"), true);
  assert.equal(reportInUse(markdown, "reports/001-acme-(berlin.md", "/data"), false, "the truncated name is not the same file");
});

test("a link inside a linked subfolder is refused, so nothing outside reports is unlinked", () => {
  const root = dataRoot();
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-orphan-linkout-")));
  const victim = path.join(outside, "victim.md");
  fs.writeFileSync(victim, "# Not a report\n");
  fs.symlinkSync(outside, path.join(root, "reports", "linked"));
  fs.symlinkSync(victim, path.join(root, "reports", "linked", "alias.md"));
  assert.deepEqual(removeReportFile(root, "reports/linked/alias.md"), { removed: false, reason: "outside-reports" });
  assert.equal(fs.existsSync(victim), true, "the file outside reports survives");
  assert.equal(fs.existsSync(path.join(root, "reports", "linked", "alias.md")), true, "the link outside reports survives too");
});

test("a second report link in a Notes cell is seen, not just the first link of the cell", () => {
  const markdown = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 44 | 2026-10-02 | Acme | Designer | 3.8/5 | Applied | — | [44](../reports/044-acme.md) | also evaluated in [2](../reports/002-acme.md) |",
  ].join("\n");
  assert.equal(reportInUse(markdown, "reports/044-acme.md", "/data"), true, "the Report cell links it");
  assert.equal(reportInUse(markdown, "reports/002-acme.md", "/data"), true, "so does the Notes cell");
  assert.equal(reportInUse(markdown, "reports/003-other.md", "/data"), false);
});

test("a tracker that could not be read is not an empty tracker", () => {
  assert.equal(trackerUnreadable(null), true, "readTrackerFile answers null on ENOENT");
  assert.equal(trackerUnreadable(undefined), true);
  assert.equal(trackerUnreadable(""), false, "an empty tracker really has no rows");
  assert.equal(trackerUnreadable("| # | Date |"), false);
});

test("a link whose parent folder resolves to reports/ itself is still removed", () => {
  const root = dataRoot();
  const reports = path.join(root, "reports");
  fs.symlinkSync(reports, path.join(reports, "self"));
  const alias = path.join(reports, "self", "alias.md");
  fs.symlinkSync(path.join(reports, "original.pdf"), alias);
  fs.writeFileSync(path.join(reports, "original.pdf"), "%PDF-1.4\n");
  assert.equal(removeReportFile(root, "reports/self/alias.md").removed, true);
  assert.equal(fs.existsSync(alias), false, "the link is gone");
  assert.equal(fs.existsSync(path.join(reports, "original.pdf")), true, "the PDF it pointed at stays");
});

test("a row that links two reports reports both, so both can be named", () => {
  const markdown = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 44 | 2026-10-02 | Acme | Designer | 3.8/5 | Applied | [cv](../pdfs/44.pdf) | [44](../reports/044-acme.md) | also evaluated in [2](../reports/002-acme.md) |",
  ].join("\n");
  assert.deepEqual(reportLinksInRow(markdown, "44"), ["pdfs/44.pdf", "reports/044-acme.md", "reports/002-acme.md"]);
  assert.deepEqual(reportLinksInRow(markdown, 44), ["pdfs/44.pdf", "reports/044-acme.md", "reports/002-acme.md"], "the number can arrive as a string or a number");
  assert.deepEqual(reportLinksInRow(markdown, "45"), [], "a row that is not there links nothing");
  assert.deepEqual(reportLinksInRow(null, "44"), []);
});

test("the row's own links skip http destinations", () => {
  const markdown = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 7 | 2026-10-02 | Acme | Designer | 3.8/5 | Applied | — | [7](../reports/007-acme.md) | [posting](https://acme.example/jobs/7) |",
  ].join("\n");
  assert.deepEqual(reportLinksInRow(markdown, "7"), ["reports/007-acme.md"]);
});

test("a row with no closing pipe keeps its last cell, and a tracker whose # is not first still finds the row", () => {
  const noClosingPipe = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 44 | 2026-10-02 | Acme | Designer | 3.8/5 | Applied | — | [44](../reports/044-acme.md) | also [2](../reports/002-acme.md)",
  ].join("\n");
  const roots = [path.resolve(import.meta.dirname, "../../..")];
  assert.deepEqual(reportLinksInRow(noClosingPipe, "44", { roots }), ["reports/044-acme.md", "reports/002-acme.md"]);

  const movedColumn = [
    "| Date | # | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 2026-10-02 | 45 | Acme | Designer | 3.8/5 | Applied | — | [45](../reports/045-acme.md) | |",
  ].join("\n");
  assert.deepEqual(reportLinksInRow(movedColumn, "45", { roots }), ["reports/045-acme.md"], "the # column is found wherever it is");
});

test("only files that still exist under reports/ count as kept", () => {
  const root = dataRoot();
  fs.writeFileSync(path.join(root, "reports", "044-acme.md"), "# Acme\n");
  const kept = keptReportFiles(root, [
    "reports/044-acme.md",
    "reports/099-gone.md",
    "output/001.pdf",
    "pdfs/44.pdf",
    "https://acme.example/44",
    { toString: null },
  ]);
  assert.deepEqual(kept, ["reports/044-acme.md"]);
});

test("a report linked from a column the web shape does not name is still seen", () => {
  const roots = [path.resolve(import.meta.dirname, "../../..")];
  const tracker = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes | Archive |",
    "|---|---|---|---|---|---|---|---|---|---|",
    "| 7 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | x | [r](../reports/007-acme.md) | note | [a](../reports/archive.md) |",
  ].join("\n");
  const links = reportLinksInRow(tracker, 7, { roots });
  assert.ok(links.includes("reports/007-acme.md"), `links: ${JSON.stringify(links)}`);
  assert.ok(links.includes("reports/archive.md"), "a link in an unmapped column is still the row's report");
});

test("a dangling report link is not counted as kept, an unreadable one is", (t) => {
  const root = dataRoot();
  fs.symlinkSync(path.join(root, "reports", "nope.md"), path.join(root, "reports", "dangling.md"));
  assert.deepEqual(keptReportFiles(root, ["reports/dangling.md"]), [], "a link whose target is gone is not a kept report");
  fs.writeFileSync(path.join(root, "reports", "there.md"), "# there\n");
  assert.deepEqual(keptReportFiles(root, ["reports/there.md"]), ["reports/there.md"]);

  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.skip("a root user can stat through any directory, so EACCES cannot be provoked here");
    return;
  }
  const locked = path.join(root, "reports", "locked");
  fs.mkdirSync(locked);
  fs.writeFileSync(path.join(locked, "hidden.md"), "# hidden\n");
  fs.chmodSync(locked, 0o000);
  try {
    assert.deepEqual(keptReportFiles(root, ["reports/locked/hidden.md"]), ["reports/locked/hidden.md"], "a report it cannot stat is kept, not dropped");
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test("every row carrying the number contributes its links, because the delete removes them all", () => {
  const roots = [path.resolve(import.meta.dirname, "../../..")];
  const tracker = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    "| 7 | 2026-12-01 | Acme | Eng | 4.2/5 | Applied | x | [r](../reports/007-acme.md) | |",
    "| 7 | 2026-12-02 | Acme | Eng | 4.0/5 | Applied | x | [r](../reports/007-acme-2.md) | duplicate number |",
  ].join("\n");
  const links = reportLinksInRow(tracker, 7, { roots });
  assert.deepEqual(links, ["reports/007-acme.md", "reports/007-acme-2.md"], "both rows are read");
});
