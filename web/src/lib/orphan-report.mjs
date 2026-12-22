// Delete the report a removed tracker row leaves behind (#9760).
//
// `tracker.mjs delete` deliberately keeps the report and says so on stderr. The
// report then fails verify-pipeline's orphan check on every run, and its hint
// names only CLI fixes, so a web-only user could not clear it. The delete dialog
// therefore offers to remove the file too, off by default.
//
// The path comes from the tracker's Report cell, i.e. a string out of a user's
// file, so it is never used as given: only a `.md` that resolves inside
// <root>/reports is ever unlinked, and a path that escapes is reported instead.
import fs from "node:fs";
import path from "node:path";

/**
 * Resolve a tracker Report cell to the file it names, when that file is a
 * markdown report inside <root>/reports.
 *
 * @param {string} root - The career-ops data root.
 * @param {string | null | undefined} report - The cell's path, with or without
 *   its leading `../`, as `tracker.mjs delete` names it.
 * @returns {string | null} The absolute path, or null when it is not a report
 *   inside the reports directory.
 */
export function reportPathInRoot(root, report) {
  const reports = path.resolve(root, "reports");
  // The cell is written relative to the tracker's folder (data/), so it can
  // arrive as ../reports/042-beta.md; the delete output already strips that, and
  // doing it here too keeps the resolver right for either form.
  const named = String(report ?? "").trim().replace(/^(?:\.\.\/)+/, "");
  if (!named) return null;
  const target = path.resolve(root, named);
  if (!target.startsWith(reports + path.sep)) return null;
  if (path.extname(target) !== ".md") return null;
  return target;
}

/**
 * Remove the report a deleted row left behind.
 *
 * @param {string} root - The career-ops data root.
 * @param {string | null | undefined} report - The path the delete named.
 * @param {{ unlink?: (file: string) => void }} [options] - `unlink` is injected
 *   so a test can prove the refusal paths never touch the filesystem.
 * @returns {{ removed: boolean, path?: string, reason?: "outside-reports" | "missing" | "unlink-failed" }}
 */
export function removeReportFile(root, report, { unlink = fs.unlinkSync } = {}) {
  const target = reportPathInRoot(root, report);
  if (!target) return { removed: false, reason: "outside-reports" };
  try {
    unlink(target);
    return { removed: true, path: target };
  } catch (error) {
    if (error?.code === "ENOENT") return { removed: false, reason: "missing" };
    return { removed: false, reason: "unlink-failed" };
  }
}
