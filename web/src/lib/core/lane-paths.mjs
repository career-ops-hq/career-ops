import fs from "node:fs";
import path from "node:path";
import { resolveCodeRoot } from "./code-root.mjs";
import { resolveTrackerPath } from "./tracker-files.mjs";

// Synchronous mirror of path-resolver.mjs's lane resolvers (resolvePipelinePath,
// scanHistoryPath, followupsPath) for the web readers and writers. The core
// module cannot be imported here: Turbopack's root is pinned to web/ (see
// profile-path.mjs). tests/web-lane-paths-parity.test.mjs pins the two
// together, and tests/lane-paths-guard.test.mjs fails a file under web/src that
// builds one of these paths itself.
//
// A relative lane value resolves against the code root, not this process's cwd
// (web/): every core script the web runs starts there (core-cli.ts), so the
// web and the scripts it spawns read the same file. tracker-files.mjs anchors
// CAREER_OPS_TRACKER the same way.

function laneOverride(name) {
  const value = process.env[name]?.trim();
  return value ? path.resolve(resolveCodeRoot(process.cwd(), process.env), value) : null;
}

// Only a missing current inbox (ENOENT, or ENOTDIR when data is a file) falls
// back to the legacy one: an unreadable data/ is an error to report, not a
// reason to read another file.
function isMissing(file) {
  try {
    fs.statSync(file);
    return false;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return true;
    throw error;
  }
}

/** The pipeline inbox: CAREER_OPS_PIPELINE, else root/data/pipeline.md, or a
 *  legacy root/pipeline.md when only that one exists. */
export function pipelinePath(root) {
  const lane = laneOverride("CAREER_OPS_PIPELINE");
  if (lane) return lane;
  const current = path.join(root, "data", "pipeline.md");
  const legacy = path.join(root, "pipeline.md");
  return isMissing(current) && fs.existsSync(legacy) ? legacy : current;
}

/** pipelinePath() as the page names it: relative to the data root when the
 *  inbox is inside it ("data/pipeline.md"), else the absolute path. */
export function pipelineLabel(root) {
  const file = pipelinePath(root);
  const rel = path.relative(root, file);
  const outside = rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  return outside ? file : rel.split(path.sep).join("/");
}

/** The scan history: CAREER_OPS_SCAN_HISTORY, else root/data/scan-history.tsv. */
export function scanHistoryPath(root) {
  return laneOverride("CAREER_OPS_SCAN_HISTORY") ?? path.join(root, "data", "scan-history.tsv");
}

/** The follow-up log: CAREER_OPS_FOLLOWUPS, else follow-ups.md beside the
 *  tracker when CAREER_OPS_TRACKER moves it, else root/data/follow-ups.md. */
export function followupsPath(root) {
  const lane = laneOverride("CAREER_OPS_FOLLOWUPS");
  if (lane) return lane;
  const dir = process.env.CAREER_OPS_TRACKER?.trim()
    ? path.dirname(resolveTrackerPath(root))
    : path.resolve(root, "data");
  return path.join(dir, "follow-ups.md");
}
