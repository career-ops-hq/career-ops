import path from "node:path";
import { ScheduledJobsView } from "@/components/scheduled-jobs-view";
import { careerOpsRoot } from "@/lib/career-ops";
import { cachedFileValue } from "@/lib/stat-file-cache.mjs";
import { healthLine, lastScanRun, parseScanRuns } from "@/lib/pipeline-health.mjs";

export const dynamic = "force-dynamic";

export default function ScheduledScansPage() {
  const runs = cachedFileValue(path.join(careerOpsRoot(), "data", "scan-runs.tsv"), "scan-runs", parseScanRuns);
  const last = runs ? lastScanRun(runs) : null;
  const fact = last
    ? healthLine({ lastScan: last, portals: null, scoring: { counts: { unscored: 0, scoring: 0, paused: 0, held: 0, failed: 0, skipped: 0 } } }, Date.now())[0]
    : null;
  return <ScheduledJobsView outsideScan={fact && last ? { text: fact.text, at: last.timestamp } : null} />;
}
