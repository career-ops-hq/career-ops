import { Radar } from "lucide-react";
import path from "node:path";
import { PortalsView } from "@/components/portals-view";
import { careerOpsRoot, portalsConfigPath } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { loadPortalsDocument, watchedCompanies, type WatchedCompany } from "@/lib/portals-config.mjs";
import { getT } from "@/lib/i18n/server";
import { rich } from "@/lib/i18n/rich";
import { readLatestPortalHealth } from "@/lib/pipeline-health-server";
import { agoText, portalStatusInfo, summarizePortals } from "@/lib/pipeline-health.mjs";

export const dynamic = "force-dynamic";

function readWatched(): { watched: WatchedCompany[]; missing: boolean; error: string | null } {
  const root = careerOpsRoot();
  try {
    // The template ships with the code, which a data-only CAREER_OPS_ROOT does not hold.
    const template = path.join(resolveCodeRoot(process.cwd(), process.env), "templates", "portals.example.yml");
    const { doc, seeded } = loadPortalsDocument(portalsConfigPath(root), template);
    return { watched: seeded ? [] : watchedCompanies(doc), missing: seeded, error: null };
  } catch (e) {
    return { watched: [], missing: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export default async function PortalsPage() {
  const t = await getT();
  const { watched, missing, error } = readWatched();
  // Name the file the page reads, which CAREER_OPS_PORTALS can move.
  const target = process.env.CAREER_OPS_PORTALS?.trim() ? portalsConfigPath(careerOpsRoot()) : "portals.yml";
  // What each scan already recorded per board, so the list shows the last
  // result without a manual health check.
  const latest = readLatestPortalHealth();
  const now = Date.now();
  const lastScan: Record<string, { label: string; group: string; ago: string; at: string }> = {};
  for (const company of watched) {
    const row = latest.get(company.name);
    if (!row) continue;
    lastScan[company.name] = { ...portalStatusInfo(row.status), ago: agoText(row.timestamp, now), at: row.timestamp };
  }
  const scanSummary = summarizePortals(latest, { names: watched.filter((c) => c.enabled).map((c) => c.name) });
  const scanSummaryAgo = agoText(scanSummary.asOf, now);
  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <div className="flex items-center gap-3">
        <Radar className="size-6 text-brand-text" />
        <h1 className="font-display text-2xl tracking-tight text-landing">{t("Portals")}</h1>
      </div>
      <p className="mt-1.5 max-w-xl text-sm text-muted">
        {t("The company job boards career-ops scans for new roles. Each scan records whether a board answered. A board that fails is skipped by every scan until it is fixed, so no roles from that company arrive.")}
      </p>
      <p className="mt-1.5 text-xs text-faint">
        {rich(t("Backed by <code>portals.yml</code> — edit it directly or ask the assistant."), {
          code: (c) => <code className="text-muted">{c}</code>,
        })}
      </p>
      {error && (
        <p role="alert" className="mt-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-600 dark:text-rose-400">
          {rich(t("Could not read <code>portals.yml</code>: {error}"), {
            code: (c) => <code>{c}</code>,
            error,
          })}
        </p>
      )}
      <div className="mt-6">
        <PortalsView watched={watched} missing={missing} target={target} lastScan={lastScan} scanSummary={{ ...scanSummary, ago: scanSummaryAgo }} />
      </div>
    </div>
  );
}
