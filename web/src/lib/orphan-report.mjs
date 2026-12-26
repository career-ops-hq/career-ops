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
//
// Server-only (it reads the filesystem). The user-facing sentences live in
// report-left-message.mjs, which the client component imports instead.
import fs from "node:fs";
import path from "node:path";
import { realInside } from "./safe-path.mjs";
import { markdownLinkTargets } from "./posting-url.mjs";
import { parseApplications, trackerRowCells } from "./tracker-table.mjs";

// Every value here arrives from a JSON body or a file, so nothing is coerced:
// String({toString: null}) throws, and that would throw after the row is gone.
const asString = (value) => (typeof value === "string" ? value : "");
const stripDots = (value) => asString(value).trim().replace(/^(?:\.\.\/)+/, "");

/**
 * Resolve a tracker Report cell to the file it names, when that file is a
 * markdown report inside <root>/reports.
 *
 * Lexical only; removeReportFile adds the physical check before unlinking.
 *
 * @param {string} root - The career-ops data root.
 * @param {unknown} report - The cell's path, with or without its leading `../`,
 *   as `tracker.mjs delete` names it.
 * @returns {string | null} The absolute path, or null when it is not a report
 *   inside the reports directory.
 */
export function reportPathInRoot(root, report) {
  const reports = path.resolve(root, "reports");
  // The cell is written relative to the tracker's folder (data/), so it can
  // arrive as ../reports/042-beta.md; the delete output already strips that, and
  // doing it here too keeps the resolver right for either form.
  const named = stripDots(report);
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
 * is not enough: a plain file is unlinked only at a path whose real location is
 * inside the real reports/ folder. A report that is itself a link is a
 * different case and is removed as the link: following it would delete the file
 * it points at and leave the link behind.
 *
 * @param {string} root - The career-ops data root.
 * @param {unknown} report - The path the delete named.
 * @param {{ unlink?: (file: string) => void, lstat?: (file: string) => { isSymbolicLink: () => boolean }, real?: (base: string, rel: string) => string | null }} [options]
 *   Injected so a test can prove the refusal paths never touch the filesystem.
 * @returns {{ removed: boolean, path?: string, reason?: "outside-reports" | "missing" | "no-permission" | "unreadable" | "unlink-failed" }}
 */
export function removeReportFile(root, report, { unlink = fs.unlinkSync, lstat = fs.lstatSync, real = realInside, realpath = fs.realpathSync } = {}) {
  const target = reportPathInRoot(root, report);
  if (!target) return { removed: false, reason: "outside-reports" };
  let info;
  try {
    info = lstat(target);
  } catch (error) {
    return { removed: false, reason: readFailure(error) };
  }
  const reports = path.resolve(root, "reports");
  // A report that is a link is removed as the link, but only when the folder
  // holding that link really is inside reports/: a linked subfolder otherwise
  // lets this unlink a link somewhere else.
  const parent = path.dirname(target);
  const parentInside =
    parent === reports ||
    samePath(realpath, parent, reports) ||
    real(reports, path.relative(reports, parent)) !== null;
  const at = info.isSymbolicLink() ? (parentInside ? target : null) : real(reports, path.relative(reports, target));
  if (!at) return { removed: false, reason: "outside-reports" };
  try {
    unlink(at);
    return { removed: true, path: at };
  } catch (error) {
    const reason = readFailure(error);
    return { removed: false, reason: reason === "unreadable" ? "unlink-failed" : reason };
  }
}

// Physical equality, which realInside deliberately rejects: a folder that
// resolves to reports/ itself is inside it.
function samePath(realpath, left, right) {
  try {
    return realpath(left) === realpath(right);
  } catch {
    return false;
  }
}

function readFailure(error) {
  const code = error?.code;
  if (code === "ENOENT") return "missing";
  if (code === "EACCES" || code === "EPERM") return "no-permission";
  return "unreadable";
}

/**
 * Whether any other tracker row still links the report. The row being deleted is
 * already gone from the file by the time this runs, so a remaining link is
 * another application using the same report, and the file must stay.
 *
 * Links are read with the tracker's own link reader (posting-url.mjs), which
 * keeps balanced parentheses in the destination: `reports/001-acme-(berlin).md`
 * is one link, not a truncated one. Destinations are compared as resolved paths
 * so `../reports/./shared.md` and `reports/shared.md` are the same file.
 *
 * @param {string | null | undefined} markdown - The tracker file's contents.
 * @param {unknown} report - The report the delete named.
 * @param {string} [root] - The data root the paths resolve against.
 * @param {{ linkTarget?: (cell: string) => string | null }} [options]
 * @returns {boolean}
 */
export function reportInUse(markdown, report, root = "", { linkTargets = markdownLinkTargets } = {}) {
  const resolve = (value) => {
    const named = stripDots(value);
    return named ? path.resolve(root || ".", named) : "";
  };
  const wanted = resolve(report);
  if (!wanted) return false;
  for (const line of String(markdown ?? "").split(/\r?\n/)) {
    // Every link in every cell: a Notes cell can name a report too, and a row
    // that only links it there still uses it.
    for (const cell of line.split("|")) {
      for (const target of linkTargets(cell)) {
        if (target && resolve(target) === wanted) return true;
      }
    }
  }
  return false;
}

/**
 * Whether the tracker's contents can be used for the in-use check at all.
 * readTrackerFile answers null when the file is not there (ENOENT) rather than
 * throwing, and an unreadable tracker is not an empty one: the report has to be
 * kept, because nothing can prove no other row uses it.
 *
 * @param {string | null | undefined} markdown
 * @returns {boolean}
 */
export function trackerUnreadable(markdown) {
  return markdown === null || markdown === undefined;
}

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
 * @param {{ orphan: unknown, previewed: unknown, deleteReport: unknown }} input
 * @returns {{ remove: boolean, reason?: "changed" } | null} null when the
 *   delete did not ask for the report at all.
 */
export function reportRemovalDecision({ orphan, previewed, deleteReport }) {
  if (deleteReport !== true || !stripDots(orphan)) return null;
  return stripDots(previewed) === stripDots(orphan) ? { remove: true } : { remove: false, reason: "changed" };
}

/**
 * Every report a tracker row links, from the row itself. `tracker.mjs delete`
 * names only the Report cell, so a row that also links a report from another
 * cell would leave the second one behind unmentioned; this is what lets the
 * panel say both were kept.
 *
 * The row is read with the tracker's own parser (tracker-table.mjs), so a row
 * with no closing pipe and a tracker whose `#` column is not the first one are
 * read the same way the rest of the app reads them.
 *
 * @param {string | null | undefined} markdown - The tracker's contents, read
 *   before the row is removed.
 * @param {string | number} n - The application number the row carries.
 * @param {{ roots?: string[], parse?: (md: string, ...roots: string[]) => object[], linkTargets?: (cell: string) => string[] }} [options]
 *   `roots` are the data root and the checkout, which is where the header
 *   aliases come from: without them a tracker whose `#` column is not the first
 *   one cannot be mapped.
 * @returns {string[]} The paths the row links, without a leading `../`.
 */
export function reportLinksInRow(markdown, n, { roots = [], parse = parseApplications, rowCells = trackerRowCells, linkTargets = markdownLinkTargets } = {}) {
  const wanted = String(n ?? "").trim();
  if (!wanted) return [];
  // The row's own cells, not the parsed row: parseApplications emits only the
  // columns the web shape names, so a report linked from an unmapped column (a
  // trailing `Archive`) would be dropped and the panel would never name it.
  let rows = null;
  try {
    rows = rowCells(String(markdown ?? ""), wanted, ...roots);
  } catch {
    rows = null;
  }
  if (!rows) {
    // Injected parsers in tests hand back parsed rows instead of cells.
    let parsed;
    try {
      parsed = parse(String(markdown ?? ""), ...roots);
    } catch {
      return [];
    }
    const row = (Array.isArray(parsed) ? parsed : []).find((candidate) => String(candidate?.n ?? "").trim() === wanted);
    if (!row) return [];
    rows = [Object.values(row)];
  }
  const links = [];
  // Every row carrying that number: `tracker.mjs delete` removes all of them, so
  // a report linked only by the second one would otherwise stay on disk unnamed.
  for (const cells of rows) {
    for (const value of cells) {
      if (typeof value !== "string") continue;
      for (const target of linkTargets(value)) {
        const named = stripDots(target);
        if (named && !/^https?:\/\//i.test(named) && !links.includes(named)) links.push(named);
      }
    }
  }
  return links;
}

/**
 * The entries of `links` that are still report files under <root>/reports.
 * A row can link a PDF, an http page or a report that is already gone; none of
 * those is a report that was kept, and naming them would be wrong.
 *
 * @param {string} root - The career-ops data root.
 * @param {unknown[]} links
 * @param {{ exists?: (file: string) => boolean }} [options]
 * @returns {string[]}
 */
function reportFileExists(file) {
  // existsSync answers false for a file it cannot stat, not only for one that is
  // not there, so a report under a directory without search permission would be
  // dropped from the kept list. Only absence is absence. Stat through the link,
  // so a dangling symlink stays excluded, as the contract above requires.
  try {
    fs.statSync(file);
    return true;
  } catch (err) {
    return err?.code !== "ENOENT" && err?.code !== "ENOTDIR";
  }
}

export function keptReportFiles(root, links, { exists = reportFileExists } = {}) {
  const kept = [];
  for (const link of Array.isArray(links) ? links : []) {
    const target = reportPathInRoot(root, link);
    if (!target || !exists(target)) continue;
    kept.push(stripDots(link));
  }
  return kept;
}
