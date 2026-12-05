"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Loader2, Radar, Wrench } from "lucide-react";
import { CompanyLogo } from "@/components/company-logo";
import { useJobs, type Job } from "@/components/jobs/job-store";
import { cn } from "@/lib/cn";
import type { WatchedCompany } from "@/lib/portals-config.mjs";
import { showPortalsSetup } from "@/lib/portals-setup.mjs";
import { useT } from "@/components/i18n-provider";
import { rich } from "@/lib/i18n/rich";
import type { T } from "@/lib/i18n";

type Company = { name: string; status: string; detail: string };
export type LastScan = { label: string; group: string; ago: string; at: string };
export type ScanSummary = { checked: number; ok: number; partial: number; unverified: number; failing: number; asOf: string | null; ago: string };

const SCAN_CHIP: Record<string, string> = {
  ok: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400",
  partial: "bg-amber-500/15 text-amber-800 dark:text-amber-400",
  unverified: "bg-amber-500/15 text-amber-800 dark:text-amber-400",
  failing: "bg-red-500/15 text-red-700 dark:text-red-400",
};
const SCAN_ORDER: Record<string, number> = { failing: 0, unverified: 1, partial: 2, ok: 3 };

type Result = { available: boolean; configured: boolean; companies: Company[]; error?: string };

const TONE: Record<string, { dot: string; chip: string }> = {
  live: { dot: "bg-emerald-500", chip: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400" },
  empty: { dot: "bg-amber-500", chip: "bg-amber-500/15 text-amber-800 dark:text-amber-400" },
  broken: { dot: "bg-red-500", chip: "bg-red-500/15 text-red-700 dark:text-red-400" },
  skipped: { dot: "bg-zinc-400", chip: "bg-surface-hover text-muted" },
};

function portalStatusLabel(t: T, status: string): string {
  switch (status) {
    case "live":
      return t("live");
    case "empty":
      return t("live · empty");
    case "broken":
      return t("broken");
    default:
      return t("no ATS");
  }
}
const ORDER: Record<string, number> = { broken: 0, empty: 1, live: 2, skipped: 3 };

export function PortalsView({
  watched,
  missing = false,
  target = "portals.yml",
  lastScan = {},
  scanSummary = null,
}: {
  watched: WatchedCompany[];
  missing?: boolean;
  target?: string;
  /** Each company's latest scan result, from data/portal-health.tsv. */
  lastScan?: Record<string, LastScan>;
  scanSummary?: ScanSummary | null;
}) {
  const t = useT();
  const [res, setRes] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const { jobs, startJob } = useJobs();

  // map the agentic "fix-portal" workers to the company they're repairing
  const fixByCompany = useMemo(() => {
    const m = new Map<string, (typeof jobs)[number]>();
    for (const j of jobs) {
      if (j.kind !== "fix-portal" || !j.input) continue;
      const ex = m.get(j.input);
      if (!ex || j.startedAt > ex.startedAt) m.set(j.input, j);
    }
    return m;
  }, [jobs]);

  function check() {
    setLoading(true);
    fetch("/api/portals/verify")
      .then((r) => r.json())
      .then(setRes)
      .catch(() => setRes({ available: false, configured: false, companies: [] }))
      .finally(() => setLoading(false));
  }

  const companies = res?.companies ?? [];
  const broken = companies.filter((c) => c.status === "broken");
  const liveN = companies.filter((c) => c.status === "live" || c.status === "empty").length;
  const sorted = [...companies].sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9));

  return (
    <div>
      <div className="flex items-center gap-3">
        <button
          onClick={check}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200 disabled:opacity-50 max-sm:min-h-[44px]"
        >
          {loading ? <Loader2 className="size-4 animate-spin" /> : <Radar className="size-4" />}
          {t("Check portal health")}
        </button>
        {loading && <span className="text-xs text-faint">{t("Probing each company's ATS… (~30–60s)")}</span>}
      </div>

      {!res && watched.length > 0 && <WatchedList watched={watched} lastScan={lastScan} scanSummary={scanSummary} />}

      {res && !res.available && !res.error && (
        <p className="mt-4 rounded-xl border border-dashed border-border bg-surface/30 p-4 text-sm text-muted">
          {rich(t("<code>verify-portals.mjs</code> not found — this needs a complete career-ops checkout (the web orchestrates the core's validator)."), {
            code: (c) => <code className="text-foreground">{c}</code>,
          })}
        </p>
      )}
      {res && !res.available && res.error && (
        <p className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-muted">
          {rich(t("<b>The portal check did not finish</b> — no portal was verified, so none is shown as healthy. Try again, or run <code>node verify-portals.mjs</code> to see why."), {
            b: (c) => <span className="font-medium text-red-700 dark:text-red-400">{c}</span>,
            code: (c) => <code className="text-foreground">{c}</code>,
          })}{" "}
          <code className="break-all font-mono text-xs text-faint">{res.error}</code>
        </p>
      )}
      {showPortalsSetup(missing, res) && (
        <p className="mt-4 rounded-xl border border-dashed border-border bg-surface/30 p-4 text-sm text-muted">
          {rich(t("No {target} yet. Copy <code2>templates/portals.example.yml</code2> to {target} and list the companies to watch. A health check does not create that file."), {
            target: <code className="break-all text-foreground">{target}</code>,
            code2: (c) => <code className="text-foreground">{c}</code>,
          })}
        </p>
      )}

      {res && res.configured && (
        <div className="mt-5">
          <p className="text-sm text-muted">
            {rich(t("{live} live · {broken} broken · {total} tracked"), {
              live: <span className="tabular-nums text-emerald-800 dark:text-emerald-400">{liveN}</span>,
              broken: <span className="tabular-nums text-red-700 dark:text-red-400">{broken.length}</span>,
              total: <span className="tabular-nums">{companies.length}</span>,
            })}
          </p>
          {broken.length > 0 && (
            <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm">
              <span className="font-medium text-red-700 dark:text-red-400">
                {t.n(broken.length, "{n} company silently drops from every scan", "{n} companies silently drop from every scan")}
              </span>{" "}
              <span className="text-muted">
                {rich(t("— their careers link is broken. Fix the <code>careers_url</code> in <code2>portals.yml</code2> (or ask the assistant to repair them)."), {
                  code: (c) => <code>{c}</code>,
                  code2: (c) => <code>{c}</code>,
                })}
              </span>
            </div>
          )}
          <ul className="mt-4 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface/40">
            {sorted.map((c) => {
              const tone = TONE[c.status] ?? TONE.skipped;
              return (
                <li key={c.name} className="flex items-center gap-3 px-4 py-2.5">
                  <CompanyLogo name={c.name} size={20} />
                  <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
                  <span className="shrink-0 text-sm font-medium">{c.name}</span>
                  <span className="truncate font-mono text-xs text-faint">{c.detail}</span>
                  <div className="ml-auto flex shrink-0 items-center gap-2">
                    {c.status === "broken" && <FixAffordance company={c.name} job={fixByCompany.get(c.name)} onFix={() => startJob({ title: t("Fix · {company}", { company: c.name }), subtitle: t("repair portal slug"), kind: "fix-portal", input: c.name, page: "/portals" })} />}
                    <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", tone.chip)}>{portalStatusLabel(t, c.status)}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function FixAffordance({ company, job, onFix }: { company: string; job?: Job; onFix: () => void }) {
  const t = useT();
  if (job?.status === "running")
    return (
      <Link href={`/jobs/${job.id}`} className="inline-flex items-center gap-1 text-xs font-medium text-brand-text">
        <Loader2 className="size-3 animate-spin" /> {t("Fixing…")}
      </Link>
    );
  if (job?.status === "done")
    return (
      <Link href={`/jobs/${job.id}`} className="text-xs font-medium text-emerald-800 dark:text-emerald-400">
        {t("repaired · re-check")}
      </Link>
    );
  return (
    <button
      onClick={onFix}
      title={t("Have the agent repair {company}'s portal slug", { company })}
      className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-muted transition-colors hover:border-brand/40 hover:text-brand-text"
    >
      <Wrench className="size-3" /> {t("Fix")}
    </button>
  );
}

function WatchedList({ watched, lastScan, scanSummary }: { watched: WatchedCompany[]; lastScan: Record<string, LastScan>; scanSummary: ScanSummary | null }) {
  const t = useT();
  const scanned = watched.filter((c) => c.enabled).length;
  const [problemsOnly, setProblemsOnly] = useState(false);
  // Problems first, then the original order, so a failing board is not on row 140.
  const ordered = useMemo(() => {
    const rank = (c: WatchedCompany) => (c.enabled ? SCAN_ORDER[lastScan[c.name]?.group ?? ""] ?? 4 : 5);
    return watched.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i);
  }, [watched, lastScan]);
  const problems = ordered.filter(({ c }) => c.enabled && ["failing", "unverified"].includes(lastScan[c.name]?.group ?? ""));
  const neverScanned = watched.filter((c) => c.enabled && !lastScan[c.name]).length;
  const shown = problemsOnly ? problems : ordered;
  return (
    <div className="mt-5">
      <p className="text-sm text-muted">
        {rich(t("{scanned} scanned · {paused} paused"), {
          scanned: <span className="tabular-nums text-foreground">{scanned}</span>,
          paused: <span className="tabular-nums">{watched.length - scanned}</span>,
        })}
      </p>
      {scanSummary && scanSummary.checked > 0 ? (
        <div className="mt-3 rounded-xl border border-border bg-surface/50 px-4 py-3 text-sm">
          <p className="font-medium text-foreground">
            {scanSummary.ago ? t("Latest scan results, newest {ago}", { ago: scanSummary.ago }) : t("Latest scan results")}
          </p>
          <ul className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-muted">
            <li>{rich(t("{n} answered"), { n: <span className="tabular-nums font-medium text-emerald-800 dark:text-emerald-400">{scanSummary.ok}</span> })}</li>
            <li>{rich(t("{n} failing"), { n: <span className={cn("tabular-nums font-medium", scanSummary.failing > 0 ? "text-red-700 dark:text-red-400" : "text-foreground")}>{scanSummary.failing}</span> })}</li>
            <li>{rich(t("{n} returned 0 jobs, not confirmed"), { n: <span className={cn("tabular-nums font-medium", scanSummary.unverified > 0 ? "text-amber-800 dark:text-amber-400" : "text-foreground")}>{scanSummary.unverified}</span> })}</li>
            <li>{rich(t("{n} read only partly"), { n: <span className="tabular-nums font-medium text-foreground">{scanSummary.partial}</span> })}</li>
            {neverScanned > 0 && <li>{rich(t("{n} never scanned"), { n: <span className="tabular-nums font-medium text-foreground">{neverScanned}</span> })}</li>}
          </ul>
          <p className="mt-1.5 text-xs text-faint">
            {t('From each board\'s last scan in the past 7 days. "Check portal health" tests every careers link again now.')}
          </p>
          {problems.length > 0 && (
            <button
              type="button"
              aria-pressed={problemsOnly}
              onClick={() => setProblemsOnly((on) => !on)}
              className="mt-2 inline-flex items-center rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]"
            >
              {problemsOnly ? t("Show all {n}", { n: watched.length }) : t("Show only the {n} with a problem", { n: problems.length })}
            </button>
          )}
        </div>
      ) : (
        <p className="mt-3 rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted">
          {t("No scan has recorded a result for these boards yet. Run a health check to see which boards still answer.")}
        </p>
      )}
      <ul className="mt-4 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface/40">
        {shown.map(({ c, i }) => {
          const scan = lastScan[c.name];
          return (
            <li key={`${i}-${c.name}`} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5", !c.enabled && "opacity-60")}>
              <CompanyLogo name={c.name} size={20} />
              <span className="min-w-0 shrink text-sm font-medium">{c.name}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-faint max-sm:hidden">{c.host}</span>
              <span className="ml-auto flex shrink-0 items-center gap-2">
                {!c.enabled ? (
                  <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] font-semibold text-muted">{t("paused")}</span>
                ) : scan ? (
                  <>
                    {scan.ago && <time dateTime={scan.at} className="text-[11px] text-faint tabular-nums max-sm:hidden">{scan.ago}</time>}
                    <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", SCAN_CHIP[scan.group] ?? SCAN_CHIP.failing)}>{scan.label}</span>
                  </>
                ) : (
                  <span className="rounded border border-dashed border-border px-1.5 py-0.5 text-[11px] text-muted">{t("Never scanned")}</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
