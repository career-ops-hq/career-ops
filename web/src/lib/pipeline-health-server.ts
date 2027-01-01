import fs from "node:fs";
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
  readBatchStates,
  parseBatchState,
  parseScanRuns,
  readLedger,
  readRunner,
  summarizePortals,
} from "@/lib/pipeline-health.mjs";

export type ScoreStateName = "unscored" | "scoring" | "unconfirmed" | "paused" | "held" | "failed" | "skipped" | "belowMinimum" | "unrecorded" | "unknown";
export type InboxScoreState = { state: ScoreStateName; detail: string; startedAt: string };

export type PipelineHealth = {
  /** Most recent row of data/scan-runs.tsv. Null when no scan is recorded. */
  lastScan: { timestamp: string; status: string; companies: number | null; boards: number | null; found: number | null; newAdded: number | null; errors: number | null } | null;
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
  /** True when portals.yml exists and cannot be read, so every past board is counted. */
  portalsError: boolean;
  /** True when data/scan-runs.tsv exists and cannot be read. */
  scanError: boolean;
  /** True when data/portal-health.tsv exists and cannot be read. */
  portalLedgerError: boolean;
  /** True when the runner's PID file exists and cannot be read. */
  runnerError: boolean;
  /** True when a batch state file exists and cannot be read. */
  batchError: boolean;
  /** Scorer state of the pending inbox, from batch/batch-state.tsv. */
  scoring: { counts: Record<Exclude<ScoreStateName, "unknown">, number>; byUrl: Record<string, InboxScoreState> };
};

/**
 * Names of the boards portals.yml scans now. Null when the file is absent or
 * unreadable: the caller then counts every company in the ledger, so a broken
 * portals.yml does not blank the health line. `broken` says which of the two.
 */
function watchedBoards(root: string): { names: string[] | null; broken: boolean } {
  try {
    const template = path.join(resolveCodeRoot(process.cwd(), process.env), "templates", "portals.example.yml");
    const { doc, seeded } = loadPortalsDocument(portalsConfigPath(root), template);
    if (seeded) return { names: null, broken: false };
    return { names: watchedCompanies(doc).filter((company) => company.enabled).map((company) => company.name), broken: false };
  } catch {
    return { names: null, broken: true };
  }
}

/**
 * Scan, portal and scoring state for the pages that show pipeline health.
 * Each ledger is optional: a missing file gives null or zero counts, never a
 * thrown error, so a new install renders. One that exists and cannot be read
 * is flagged, and the health line names it.
 */
export function readPipelineHealth(pendingUrls: string[]): PipelineHealth {
  const root = careerOpsRoot();
  const { value: runs, broken: scanError } = readLedger(() => cachedFileValue(path.join(root, "data", "scan-runs.tsv"), "scan-runs", parseScanRuns));
  const { value: latest, broken: portalLedgerError } = readLedger(() => cachedFileValue(path.join(root, "data", "portal-health.tsv"), "portal-latest", latestPortalHealth));
  // batch-runner.sh keeps its state and pid beside itself, in the checkout,
  // wherever the data root is. Both state files are read, as
  // path-resolver.mjs resolveBatchStatePaths() does.
  const codeBatch = path.join(resolveCodeRoot(process.cwd(), process.env), "batch");
  const stateFiles = [...new Set([path.resolve(root, "batch", "batch-state.tsv"), path.join(codeBatch, "batch-state.tsv")])];
  const { batch, broken: batchError } = readBatchStates(stateFiles, (file) => cachedFileValue(file, "batch-state", parseBatchState));
  const { active: runnerActive, broken: runnerError } = readRunner(() => fs.readFileSync(path.join(codeBatch, "batch-runner.pid"), "utf8"));
  const boards = latest ? watchedBoards(root) : { names: null, broken: false };
  return {
    lastScan: runs ? lastScanRun(runs) : null,
    widerScan: runs ? widerRecentScan(runs) : null,
    // The same boards the Portals page counts, so the two never disagree.
    portals: latest ? summarizePortals(latest, { names: boards.names }) : null,
    portalsError: boards.broken,
    scanError,
    portalLedgerError,
    runnerError,
    batchError,
    scoring: inboxScoreStates(pendingUrls, batch, { runnerActive, batchError }) as PipelineHealth["scoring"],
  };
}
