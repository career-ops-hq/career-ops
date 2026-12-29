"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CirclePause, Coins, Loader2, RotateCcw } from "lucide-react";
import { useJobs } from "@/components/jobs/job-store";
import { EvaluationOptions, useEvaluationOptions } from "@/components/evaluation-options";
import { useT } from "@/components/i18n-provider";
import { pipelineQuery } from "@/lib/pipeline-navigation.mjs";
import { rescoreState } from "@/lib/rescore-state.mjs";
import { estimateRunCost, formatRunCostEstimate } from "@/lib/run-cost-estimate.mjs";

// Evaluates an already tracked posting again, for example after cv.md or the
// profile changed. It is the ordinary evaluate run: merge-tracker.mjs updates the
// row in place and links the new report. The sections and the cost are shown first,
// and nothing runs until the user confirms.
export function RescoreButton({ n, url, company, role }: { n: string; url: string; company: string; role?: string }) {
  const t = useT();
  const router = useRouter();
  const listQuery = pipelineQuery(useSearchParams().toString());
  const jobQuery = listQuery ? `?${listQuery}` : "";
  const { jobs, ready, startJob } = useJobs();
  const { sections, setSections } = useEvaluationOptions();
  const [open, setOpen] = useState(false);
  const state = useMemo(() => rescoreState(jobs, url), [jobs, url]);
  const estimate = useMemo(() => estimateRunCost(jobs, "evaluate", 1, sections), [jobs, sections]);

  if (state.kind !== "idle") {
    const review = state.kind === "review";
    return (
      <Link
        href={`/jobs/${state.jobId}${jobQuery}`}
        className={`inline-flex items-center justify-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium max-sm:min-h-[44px] ${review ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-400" : "border-brand/40 bg-brand-soft text-brand-text"}`}
      >
        {review ? <CirclePause className="size-3.5" /> : <Loader2 className="size-3.5 motion-safe:animate-spin" />}
        {review ? t("Needs review") : t("Re-scoring…")}
      </Link>
    );
  }

  const confirm = () => {
    setOpen(false);
    const id = startJob({ title: t("Re-score · {company}", { company }), subtitle: role, kind: "evaluate", input: url, page: `/pipeline/${n}`, evaluationSections: sections });
    if (id) router.push(`/jobs/${id}${jobQuery}`);
  };

  return (
    <>
      <button
        type="button"
        // Until the saved runs load, one already in flight is not known about.
        disabled={!ready}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={t("Evaluate this posting again with your current CV and profile")}
        className="inline-flex items-center justify-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand-text disabled:opacity-50 max-sm:min-h-[44px]"
      >
        <RotateCcw className="size-3.5" /> {t("Re-score")}
      </button>
      {open && (
        <div role="group" aria-label={t("Re-score")} className="basis-full rounded-2xl border border-border bg-surface/50 p-4">
          <EvaluationOptions sections={sections} onChange={setSections} />
          <p className="mt-3 text-xs text-muted">{t("The tracker row gets the new score, date and report. Its status and notes stay. Re-scoring does not rebuild the tailored CV, and an existing PDF stays marked as ready.")}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" onClick={confirm} className="inline-flex items-center gap-1.5 rounded-full bg-brand px-3 py-1.5 text-xs font-medium text-brand-foreground shadow-sm transition-colors hover:bg-brand-200 max-sm:min-h-[44px]">
              <RotateCcw className="size-3.5" /> {t("Re-score now")}
            </button>
            <span className="inline-flex items-center gap-1 text-xs text-muted">
              <Coins className="size-3.5 text-brand-text" /> {formatRunCostEstimate(estimate, t("No estimate for this selection yet"))}
            </span>
            <button type="button" onClick={() => setOpen(false)} className="text-xs text-muted hover:text-brand-text max-sm:min-h-[44px]">
              {t("Cancel")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
