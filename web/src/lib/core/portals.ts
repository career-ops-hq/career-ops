import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { loadYaml } from "@/lib/core/yaml-document.mjs";
import { careerOpsRoot, portalsConfigPath } from "@/lib/career-ops";
import { DEFAULT_FILTERS, cleanChips, type ExploreFilters } from "@/lib/explore";
import { profileTargetKeywords } from "@/lib/profile-keywords.mjs";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { workplacePolicyConfig } from "./workplace-policy.mjs";
import { coreProviderIds, enabledSavedBoards, exploreTempName, reapAbandonedExploreFiles, savedBoardsPortalsYaml } from "./saved-boards.mjs";
import { resolveCodeRoot } from "./code-root.mjs";

/**
 * ACL for portals.yml — the core's scan-filter config (a CONTRACT entry-point,
 * see reference_web_core_sync_protocol). The Explorer NEVER mutates the user's
 * real portals.yml: it writes an EPHEMERAL filter file and points the scanner at
 * it via CAREER_OPS_PORTALS, so an ad-hoc search can't clobber the curated config.
 * We also read the real portals.yml + config/profile.yml (tolerantly) only to
 * SEED sensible defaults for the first search.
 *
 * Filter semantics mirror scan.mjs::buildTitleFilter / buildLocationFilter:
 *   title positive → substring match (empty = everything matches)
 *   title negative → substring reject
 *   location block_hard > always_allow > block > allow (case-insensitive substring);
 *   block_hard is the one tier always_allow cannot override (scan.mjs, #2956)
 */
type FilterLists = Pick<ExploreFilters, "positive" | "negative" | "allow" | "block" | "alwaysAllow" | "blockHard">;

function listFrom(v: unknown): string[] {
  return cleanChips(v);
}

// serializePortals lives in portals-serialize.mjs (pure, no TS deps) so the web
// `node --test` suite can load it — the block_hard round-trip (#3102) is exactly
// a "don't silently drop a tier" property that has to be asserted, not eyeballed.
export { serializePortals } from "./portals-serialize.mjs";
import { serializePortals } from "./portals-serialize.mjs";

/** The saved boards and the workplace policy of ONE read of portals.yml
 *  (#9444): the saved-boards run must never pair a board list with a policy
 *  from a later revision of the file. A policy that does not parse is kept as
 *  its error, so the run fails as the ATS path does instead of going unguarded. */
export type SavedBoardsSnapshot = {
  boards: Record<string, unknown>[];
  policy?: Record<string, unknown>;
  policyError?: string;
};

/** Write the ephemeral filter file to a temp path; caller cleans it up. With a
 *  snapshot, its workplace policy is the one written, so every source of one
 *  Explore search runs under the same revision of portals.yml; with boards
 *  (the saved-boards run), the file also lists the snapshot's tracked_companies
 *  for scan.mjs (#9444). */
export function writeTempPortals(f: FilterLists, saved?: SavedBoardsSnapshot, { boards = true }: { boards?: boolean } = {}): string {
  // A copy a crashed or killed web process left behind is reclaimed first: with
  // saved boards it holds the user's portals.yml entries (#9444).
  reapAbandonedExploreFiles(os.tmpdir());
  const file = path.join(os.tmpdir(), exploreTempName(randomUUID()));
  // Conditional workplace policy is a profile constraint, not a search chip.
  // Keep it in ad-hoc scans too; malformed config must not disable the guard.
  let policy: Record<string, unknown> | undefined;
  if (saved) {
    if (saved.policyError) throw new Error(saved.policyError);
    policy = saved.policy;
  } else {
    try {
      const parsed = loadYaml(fs.readFileSync(portalsConfigPath(), "utf8"));
      policy = workplacePolicyConfig(parsed);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const filters = serializePortals(f, policy);
  // Owner-only: with saved boards the copy holds the user's portals.yml entries,
  // and os.tmpdir() can be shared (#9444).
  fs.writeFileSync(file, saved && boards ? savedBoardsPortalsYaml(filters, saved.boards) : filters, { encoding: "utf8", mode: 0o600 });
  return file;
}

/** The enabled tracked_companies of the real portals.yml, read-only. A missing
 *  file has none; one that cannot be read or parsed is an error naming it. */
export function readSavedBoards(): Record<string, unknown>[] {
  return readSavedBoardsSnapshot().boards;
}

/** The saved boards and their workplace policy from one parse of portals.yml.
 *  A missing file is an empty snapshot. A file that cannot be read or parsed
 *  throws an error naming portals.yml, so a broken file fails the search the
 *  user can fix, never silently drops their saved boards. */
export function readSavedBoardsSnapshot(): SavedBoardsSnapshot {
  const file = portalsConfigPath();
  let parsed: unknown;
  try {
    parsed = loadYaml(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { boards: [] };
    throw new Error(`portals.yml could not be read (${file}): ${error instanceof Error ? error.message : String(error)}`);
  }
  const doc = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  const boards = enabledSavedBoards(doc, {
    coreProviders: coreProviderIds(resolveCodeRoot(process.cwd(), process.env)),
  });
  if (!doc) return { boards };
  try {
    const policy = workplacePolicyConfig(doc) as Record<string, unknown> | undefined;
    return policy ? { boards, policy } : { boards };
  } catch (error) {
    return { boards, policyError: error instanceof Error ? error.message : "location_filter is not valid" };
  }
}

export function cleanupTempPortals(file: string): void {
  try {
    if (file.startsWith(os.tmpdir()) && file.includes("career-ops-explore-")) fs.unlinkSync(file);
  } catch {
    /* best-effort */
  }
}

function readYamlMapping(file: string): Record<string, unknown> | null {
  try {
    const doc = loadYaml(fs.readFileSync(file, "utf8"));
    return doc && typeof doc === "object" ? (doc as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Tolerantly seed first-search defaults from the user's real config. Reads
 * portals.yml (title_filter / location_filter) and falls back to
 * config/profile.yml (target_roles, location) for the positive keywords when
 * portals has none. Never throws — a bare checkout just yields DEFAULT_FILTERS.
 */
export function seedExploreFilters(): { filters: ExploreFilters; seededFrom: string[] } {
  const filters: ExploreFilters = { ...DEFAULT_FILTERS, ats: [...DEFAULT_FILTERS.ats] };
  const seededFrom: string[] = [];

  const portals = readYamlMapping(portalsConfigPath());
  if (portals) {
    const tf = (portals.title_filter ?? {}) as Record<string, unknown>;
    const lf = (portals.location_filter ?? {}) as Record<string, unknown>;
    filters.positive = listFrom(tf.positive);
    filters.negative = listFrom(tf.negative);
    filters.allow = listFrom(lf.allow);
    filters.block = listFrom(lf.block);
    filters.alwaysAllow = listFrom(lf.always_allow);
    filters.blockHard = listFrom(lf.block_hard);
    if (filters.positive.length || filters.allow.length || filters.block.length || filters.blockHard.length) seededFrom.push("portals.yml");
  }

  if (filters.positive.length === 0) {
    // Shape-reading lives in profile-keywords.mjs, mirroring the core's
    // providers/_profile-keywords.mjs. Inlined here it had drifted from the
    // core on BOTH fields — `primary` read as a string when it is a list,
    // `archetypes` spread raw when its entries are objects — so this fallback
    // returned nothing for every profile.yml the app itself writes.
    const fromRoles = listFrom(profileTargetKeywords(readYamlMapping(getProfilePath(careerOpsRoot()))));
    if (fromRoles.length) {
      filters.positive = fromRoles;
      seededFrom.push("profile.yml");
    }
  }

  return { filters, seededFrom };
}

export { listFrom as normalizeKeywords };
