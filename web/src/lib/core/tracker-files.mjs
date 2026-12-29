import fs from "node:fs";
import os from "node:os";
import { isPluginInstallCopy, UnsafeDataRootError } from "./data-root.mjs";
import path from "node:path";
import { resolveCodeRoot } from "./code-root.mjs";

// The tracker path as given, before symlinks are resolved: path-resolver.mjs
// `rawTrackerPath`, made absolute.
function rawTrackerPath(root) {
  const override = process.env.CAREER_OPS_TRACKER?.trim();
  // Mirror the CLI's codebase-relative override even when the web process
  // runs from web/ or an external deployment with CAREER_OPS_CODE_ROOT.
  if (override) return path.resolve(resolveCodeRoot(process.cwd()), override);
  return path.resolve(
    fs.existsSync(path.join(root, "data/applications.md"))
      ? path.join(root, "data/applications.md")
      : path.join(root, "applications.md")
  );
}

// Artifact links belong to the lexical tracker workspace, not the candidate
// data root or the tracker symlink target. Keep an unsplit root intact even
// when its own name is "data". Mirrors resolveWorkspaceRootFor in the core.
export function resolveArtifactWorkspace(root) {
  const dir = process.env.CAREER_OPS_TRACKER?.trim()
    ? path.dirname(rawTrackerPath(root))
    : null;
  const workspace = dir === null ? path.resolve(root) : path.basename(dir) === "data" ? path.dirname(dir) : dir;
  const host = { homedir: os.homedir, realpath: fs.realpathSync, platform: process.platform };
  if (isPluginInstallCopy(workspace, process.env, host)) {
    throw new UnsafeDataRootError(workspace, "CAREER_OPS_TRACKER", host);
  }
  return workspace;
}

// Synchronous mirror of path-resolver.mjs for the synchronous web readers.
// tracker-files.test.mjs checks parity against the core resolver, including
// overrides, legacy layouts, and symlinks.
export function resolveTrackerPath(root) {
  const candidate = rawTrackerPath(root);
  try {
    return fs.realpathSync(candidate);
  } catch {
    return candidate;
  }
}

// Folders the tracker's relative links resolve from, same as tracker-utils.mjs
// `trackerLinkDirsFor`: the realpathed tracker's folder, then the folder of the
// path as given. They differ for a symlinked tracker file, whose links an
// editor resolves from the link's folder (#5374).
export function trackerLinkDirs(root) {
  return [...new Set([path.dirname(resolveTrackerPath(root)), path.dirname(rawTrackerPath(root))])];
}

export function readTrackerFile(root, sibling) {
  const tracker = resolveTrackerPath(root);
  const file = sibling ? path.join(path.dirname(tracker), sibling) : tracker;
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
