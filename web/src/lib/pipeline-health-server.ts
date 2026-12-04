import path from "node:path";
import { careerOpsRoot, portalsConfigPath } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { loadPortalsDocument, watchedCompanies } from "@/lib/portals-config.mjs";
import { cachedFileValue } from "@/lib/stat-file-cache.mjs";
import {
  inboxScoreStates,
  lastScanRun,
  widerRecentScan,
  latestPortalHealth,
  parseBatchState,
  parseScanRuns,
  summarizePortals,
} from "@/lib/pipeline-health.mjs";

export type ScoreStateName = "unscored" | "scoring" | "paused" | "held" | "failed" | "skipped";
export type InboxScoreState = { state: ScoreStateName; detail: string; startedAt: string };

export type PipelineHealth = {
  /** Most recent row of data/scan-runs.tsv. Null when no scan is recorded. */
  lastScan: { timestamp: string; status: string; companies: number; found: number; newAdded: number; errors: number } | null;
  /** The widest run of the past week, when the latest run checked fewer companies. */
  widerScan: { timestamp: string; companies: number; newAdded: number } | null;
  /** Latest check per company from data/portal-health.tsv. Null when that file is absent. */
  portals: {
    checked: number;
    ok: number;
    partial: number;
    unverified: number;
    failing: number;
    asOf: string | null;
    problems: { company: string; status: string; label: string; group: string; timestamp: string }[];
  } | null;
  /** Scorer state of the pending inbox, from batch/batch-state.tsv. */
  scoring: { counts: Record<ScoreStateName, number>; byUrl: Record<string, InboxScoreState> };
};

/** Latest portal status per company. Empty when the ledger is absent. */
export function readLatestPortalHealth(): Map<string, { timestamp: string; status: string }> {
  const file = path.join(careerOpsRoot(), "data", "portal-health.tsv");
  return cachedFileValue(file, "portal-latest", latestPortalHealth) ?? new Map();
}

/**
 * Names of the boards portals.yml scans now. Null when the file is absent or
 * unreadable: the caller then counts every company in the ledger, so a broken
 * portals.yml does not blank the health line.
 */
function watchedNames(root: string): string[] | null {
  try {
    const template = path.join(resolveCodeRoot(process.cwd(), process.env), "templates", "portals.example.yml");
    const { doc, seeded } = loadPortalsDocument(portalsConfigPath(root), template);
    if (seeded) return null;
    return watchedCompanies(doc).filter((company) => company.enabled).map((company) => company.name);
  } catch {
    return null;
  }
}

/**
 * Scan, portal and scoring state for the pages that show pipeline health.
 * Each ledger is optional: a missing file gives null or zero counts, never a
 * thrown error, so a new install renders.
 */
export function readPipelineHealth(pendingUrls: string[]): PipelineHealth {
  const root = careerOpsRoot();
  const runs = cachedFileValue(path.join(root, "data", "scan-runs.tsv"), "scan-runs", parseScanRuns);
  const latest = cachedFileValue(path.join(root, "data", "portal-health.tsv"), "portal-latest", latestPortalHealth);
  const batch = cachedFileValue(path.join(root, "batch", "batch-state.tsv"), "batch-state", parseBatchState) ?? new Map();
  return {
    lastScan: runs ? lastScanRun(runs) : null,
    widerScan: runs ? widerRecentScan(runs) : null,
    // The same boards the Portals page counts, so the two never disagree.
    portals: latest ? summarizePortals(latest, { names: watchedNames(root) }) : null,
    scoring: inboxScoreStates(pendingUrls, batch) as PipelineHealth["scoring"],
  };
}
