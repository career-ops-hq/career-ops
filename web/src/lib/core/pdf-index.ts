import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { careerOpsRoot } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";

/**
 * ACL for the core's `resolvePdfIndexPath`/`resolveTrackerPath` (tracker-utils.mjs)
 * — the shared manifest-path resolver merge-tracker.mjs, sync-pdf-flags.mjs, and
 * find.mjs all use (#2471).
 *
 * DERIVED, NOT COPIED (#2369, #2666). The manifest path used to be rebuilt from a
 * `"data/pdf-index.tsv"` literal in each reader, and each picked its own base
 * directory — so a script resolving the tracker from `CAREER_OPS_TRACKER` could
 * read one workspace's manifest against another's tracker. `resolvePdfIndexPath`
 * exists specifically to make that impossible: one definition, including the
 * `CAREER_OPS_PDF_INDEX` override, for every reader.
 *
 * We can't `import` it statically: the core lives in the USER's checkout,
 * resolved at runtime via resolveCodeRoot(), and is not a build dependency of this
 * app. So we import it dynamically per resolved root and cache the module —
 * keyed by path, and NEVER caching a failure (the lesson from #2590, where a
 * cached fallback pinned stale definitions for the process lifetime).
 */

type TrackerUtils = {
  resolveTrackerPath: (rootDir: string) => string;
  resolvePdfIndexPath: (trackerPath: string) => string;
  /** The manifest for a workspace root, resolved from the root's own spelling. */
  resolvePdfIndexPathFor?: (rootDir: string) => string;
};

/**
 * The manifest path for `root`, from the core's own resolver.
 *
 * `resolvePdfIndexPathFor(root)` is the one the scripts write through: it takes
 * the workspace root as given, so a tracker that is a symlinked FILE
 * (`data/applications.md` linked into a private repo while `reports/` and
 * `output/` stay in the checkout) keeps `data/pdf-index.tsv` beside the link,
 * where the writers put it (#5374). Passing the canonical tracker to
 * `resolvePdfIndexPath` looked beside the link's target instead, so a CV the
 * scripts had just recorded did not appear here (santifer on #8898).
 *
 * An older checkout has only the tracker-taking form; it is still used, so the
 * viewer keeps working there rather than going dark.
 */
function manifestFor(utils: TrackerUtils, root: string): string {
  return utils.resolvePdfIndexPathFor
    ? utils.resolvePdfIndexPathFor(root)
    : utils.resolvePdfIndexPath(utils.resolveTrackerPath(root));
}

const modCache = new Map<string, TrackerUtils>();

let warned = false;

/** The absolute path to data/pdf-index.tsv for the current workspace, or null
 *  if the core module couldn't be loaded (older checkout). Falling back to a
 *  hardcoded literal here would reintroduce #2471 for non-default layouts, so
 *  callers must treat null as "can't resolve" rather than guessing a path. */
export async function resolvePdfIndexPath(): Promise<string | null> {
  const root = careerOpsRoot();
  if (!fs.existsSync(root)) return null;
  const file = path.join(resolveCodeRoot(process.cwd(), process.env), "tracker-utils.mjs");
  const hit = modCache.get(file);
  if (hit) return manifestFor(hit, root);
  try {
    const mod = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as Partial<TrackerUtils>;
    if (typeof mod.resolveTrackerPath === "function" && typeof mod.resolvePdfIndexPath === "function") {
      const utils = mod as TrackerUtils;
      modCache.set(file, utils); // only successes are cached (#2590)
      return manifestFor(utils, root);
    }
    if (!warned) {
      warned = true;
      console.warn(`[career-ops] ${file} has no resolveTrackerPath/resolvePdfIndexPath export — update career-ops to enable the tailored-CV viewer.`);
    }
  } catch {
    if (!warned) {
      warned = true;
      console.warn(`[career-ops] could not load ${file} — update career-ops to enable the tailored-CV viewer.`);
    }
  }
  return null;
}
