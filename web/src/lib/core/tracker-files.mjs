import fs from "node:fs";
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

// Mirror of path-resolver.mjs `realTrackerPath`, which says why. Not
// realpathSync.native(): on macOS that writes names in their stored case, and
// report links are checked against the data root as it was typed.
function realTrackerPath(file) {
  if (process.platform === "win32") return fs.realpathSync(file);
  let real = path.sep;
  const names = file.split(path.sep);
  while (names.length) {
    const next = path.join(/* turbopackIgnore: true */ real, names.shift());
    if (!fs.lstatSync(/* turbopackIgnore: true */ next).isSymbolicLink()) {
      real = next;
      continue;
    }
    fs.statSync(/* turbopackIgnore: true */ next); // Throws for a link that leads nowhere or in a circle.
    const target = fs.readlinkSync(/* turbopackIgnore: true */ next);
    if (path.isAbsolute(target)) real = path.sep;
    names.unshift(...target.split(path.sep));
  }
  return real;
}

// Synchronous mirror of path-resolver.mjs for the synchronous web readers.
// tracker-files.test.mjs checks parity against the core resolver, including
// overrides, legacy layouts, and symlinks.
export function resolveTrackerPath(root) {
  const candidate = rawTrackerPath(root);
  try {
    return realTrackerPath(candidate);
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
