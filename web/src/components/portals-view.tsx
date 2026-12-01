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
}: {
  watched: WatchedCompany[];
  missing?: boolean;
  target?: string;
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

      {!res && watched.length > 0 && <WatchedList watched={watched} />}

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
          {rich(t("No <code1>{target}</code1> yet. Copy <code2>templates/portals.example.yml</code2> to <code1>{target}</code1> and list the companies to watch. A health check does not create that file."), {
            target,
            code1: (c) => <code className="break-all text-foreground">{c}</code>,
            code2: (c) => <code className="text-foreground">{c}</code>,
          })}
        </p>
      )}

      {res && res.configured && (
        <div className="mt-5">
          <p className="text-sm text-muted">
            {rich(t("<l>{live}</l> live · <b1>{broken}</b1> broken · <n>{total}</n> tracked"), {
              l: (c) => <span className="tabular-nums text-emerald-800 dark:text-emerald-400">{c}</span>,
              b1: (c) => <span className="tabular-nums text-red-700 dark:text-red-400">{c}</span>,
              n: (c) => <span className="tabular-nums">{c}</span>,
              live: liveN,
              broken: broken.length,
              total: companies.length,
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

function WatchedList({ watched }: { watched: WatchedCompany[] }) {
  const t = useT();
  const scanned = watched.filter((c) => c.enabled).length;
  return (
    <div className="mt-5">
      <p className="text-sm text-muted">
        {rich(t("<s1>{scanned}</s1> scanned · <p1>{paused}</p1> paused · run a health check to see which boards still answer"), {
          s1: (c) => <span className="tabular-nums text-foreground">{c}</span>,
          p1: (c) => <span className="tabular-nums">{c}</span>,
          scanned,
          paused: watched.length - scanned,
        })}
      </p>
      <ul className="mt-4 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface/40">
        {watched.map((c, i) => (
          <li key={`${i}-${c.name}`} className={cn("flex items-center gap-3 px-4 py-2.5", !c.enabled && "opacity-60")}>
            <CompanyLogo name={c.name} size={20} />
            <span className="shrink-0 text-sm font-medium">{c.name}</span>
            <span className="truncate font-mono text-xs text-faint">{c.host}</span>
            {!c.enabled && (
              <span className="ml-auto shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                {t("paused")}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
