// Delete the report a removed tracker row leaves behind (#9760).
//
// `tracker.mjs delete` deliberately keeps the report and says so on stderr. The
// report then fails verify-pipeline's orphan check on every run, and its hint
// names only CLI fixes, so a web-only user could not clear it. The delete dialog
// therefore offers to remove the file too, off by default.
//
// The path comes from the tracker's Report cell, i.e. a string out of a user's
// file, and reports are the user's own files with no copy kept, so containment
// is checked twice: lexically here, and physically with safe-path's realInside
// before anything is unlinked. A `reports/` that is itself a symlink still
// works, because both sides of that comparison are real paths.
import fs from "node:fs";
import path from "node:path";
import { realInside } from "./safe-path.mjs";

/**
 * Resolve a tracker Report cell to the file it names, when that file is a
 * markdown report inside <root>/reports.
 *
 * Lexical only; removeReportFile adds the physical check before unlinking.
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
 * A directory symlink inside reports/ can point anywhere, so the lexical check
 * is not enough: the file is unlinked only at a path whose real location is
 * inside the real reports/ folder.
 *
 * @param {string} root - The career-ops data root.
 * @param {string | null | undefined} report - The path the delete named.
 * @param {{ unlink?: (file: string) => void, real?: (base: string, rel: string) => string | null, exists?: (file: string) => boolean }} [options]
 *   Injected so a test can prove the refusal paths never touch the filesystem.
 * @returns {{ removed: boolean, path?: string, reason?: "outside-reports" | "missing" | "unlink-failed" }}
 */
export function removeReportFile(root, report, { unlink = fs.unlinkSync, real = realInside, exists = fs.existsSync } = {}) {
  const target = reportPathInRoot(root, report);
  if (!target) return { removed: false, reason: "outside-reports" };
  const reports = path.resolve(root, "reports");
  const contained = real(reports, path.relative(reports, target));
  if (!contained) {
    // realInside answers null for a file that is not there as well as for one
    // that leads outside; only the second is a refusal worth naming as one.
    return exists(target) ? { removed: false, reason: "outside-reports" } : { removed: false, reason: "missing" };
  }
  try {
    unlink(contained);
    return { removed: true, path: contained };
  } catch (error) {
    if (error?.code === "ENOENT") return { removed: false, reason: "missing" };
    return { removed: false, reason: "unlink-failed" };
  }
}

/**
 * What to tell the user when the row went but its report stayed. Each reason is
 * a different sentence, and none of them asks for the delete to be repeated:
 * the row is already gone by the time this is shown.
 *
 * @param {string} reason - The route's `reportRemoveReason`.
 * @returns {string} An i18n key, with the `{n}` and `{file}` placeholders.
 */
export function reportLeftMessage(reason) {
  if (reason === "missing") return "Application #{n} was removed. Its report file ({file}) was already gone.";
  if (reason === "changed")
    return "Application #{n} was removed. Its report link changed while you were confirming, so {file} was left on disk.";
  return "Application #{n} was removed, but its report file ({file}) could not be deleted. You can delete it from your reports folder.";
}

const stripDots = (value) => String(value ?? "").trim().replace(/^(?:\.\.\/)+/, "");

/**
 * Decide whether this delete may remove the report, before any file is touched.
 *
 * The dialog previews a report and the delete names one again, and a CLI
 * re-evaluation can rewrite the row's Report cell in between. Consent is bound
 * to the previewed path, so a delete that names a different file is refused
 * rather than deleting a report the user never saw.
 *
 * `deleteReport` must be the boolean `true`: the route's body type is
 * compile-time only, and the string "false" is truthy.
 *
 * @param {{ orphan: string | null | undefined, previewed: unknown, deleteReport: unknown }} input
 * @returns {{ remove: boolean, reason?: "changed" } | null} null when the
 *   delete did not ask for the report at all.
 */
export function reportRemovalDecision({ orphan, previewed, deleteReport }) {
  if (deleteReport !== true || !orphan) return null;
  return stripDots(previewed) === stripDots(orphan) ? { remove: true } : { remove: false, reason: "changed" };
}
