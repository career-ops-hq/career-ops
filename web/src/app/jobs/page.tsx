"use client";

import Link from "next/link";
import { Check, AlertTriangle, Loader2, Trash2, CirclePause } from "lucide-react";
import { useJobs } from "@/components/jobs/job-store";
import { evaluationGateForJob, isClearableJob, jobStateLabel } from "@/lib/job-gate.mjs";
import { pillTone } from "@/components/jobs/worker-pills";
import { cn } from "@/lib/cn";
import { useT } from "@/components/i18n-provider";
import { rich } from "@/lib/i18n/rich";
import type { T } from "@/lib/i18n";

const TONE_CHIP = {
  good: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400",
  warn: "bg-amber-500/15 text-amber-800 dark:text-amber-400",
  bad: "bg-red-500/15 text-red-700 dark:text-red-400",
  muted: "bg-surface-hover text-muted",
} as const;

function translateJobState(t: T, label: string): string {
  switch (label) {
    case "Needs review":
      return t("Needs review");
    case "Skipped":
      return t("Skipped");
    case "Completed":
      return t("Completed");
    case "Failed":
      return t("Failed");
    case "Running":
      return t("Running");
    default:
      return label;
  }
}

export default function JobsHistory() {
  const { jobs, clearFinished } = useJobs();
  const t = useT();

  return (
    <div className="mx-auto max-w-4xl px-6 py-10">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="font-display text-2xl tracking-tight text-landing">{t("Workers")}</h1>
          <p className="mt-1 text-sm text-muted">
            {rich(t("AI runs started from this dashboard, kept in this browser. {n} total."), {
              n: <span className="tabular-nums">{jobs.length}</span>,
            })}
          </p>
        </div>
        {jobs.some(isClearableJob) && (
          <button
            onClick={clearFinished}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
          >
            <Trash2 className="size-3.5" /> {t("Clear finished")}
          </button>
        )}
      </div>

      {jobs.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-border bg-surface/30 px-6 py-12 text-center text-sm text-muted">
          {rich(t("No workers yet. Hit <b>Evaluate</b> on an inbox posting to start one."), {
            b: (c) => <span className="text-foreground">{c}</span>,
          })}
          <span className="mt-2 block">
            {rich(t("Ran an evaluation from your AI CLI? It shows up in <link>Pipeline</link>, not here."), {
              link: (c) => (
                <Link href="/pipeline?tab=ALL" className="text-foreground underline-offset-2 hover:underline">
                  {c}
                </Link>
              ),
            })}
          </span>
        </div>
      ) : (
        <ul className="mt-6 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface/40">
          {jobs.map((j) => {
            const tone = pillTone(j);
            const gate = evaluationGateForJob(j);
            return (
              <li key={j.id}>
                <Link href={`/jobs/${j.id}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-hover">
                  {j.status === "running" ? (
                    <Loader2 className="size-4 shrink-0 animate-spin text-brand-text" />
                  ) : gate || j.status === "gated" ? (
                    <CirclePause className="size-4 shrink-0 text-amber-500" />
                  ) : j.status === "error" ? (
                    <AlertTriangle className="size-4 shrink-0 text-red-400" />
                  ) : (
                    <Check className="size-4 shrink-0 text-emerald-500" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{j.title}</div>
                    {(j.subtitle || j.result?.summary) && (
                      <div className="truncate text-xs text-muted">{j.result?.summary || j.subtitle}</div>
                    )}
                  </div>
                  {j.status === "done" && j.result?.score != null && (
                    <span className={cn("shrink-0 rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums", TONE_CHIP[tone])}>
                      {j.result.score}/5
                    </span>
                  )}
                  <span className="hidden shrink-0 text-xs capitalize text-faint sm:block">{translateJobState(t, jobStateLabel(j))}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
