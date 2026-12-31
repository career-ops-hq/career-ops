"use client";

import { useEffect, useMemo } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FileDown, Loader2, FileText, RotateCcw, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { useJobs } from "@/components/jobs/job-store";
import { CostBadge } from "@/components/cost/cost-badge";
import { CvPdfFileActions } from "@/components/cv-pdf-file-actions";
import { pdfButtonState, pdfJobRefreshesReport, type PdfFailure } from "@/lib/pdf-button-state.mjs";
import { pdfViewHref } from "@/lib/cv-pdf-query.mjs";
import { pipelineQuery } from "@/lib/pipeline-navigation.mjs";
import { useT } from "@/components/i18n-provider";

const quietPill =
  "inline-flex items-center justify-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]";

// Fires the real career-ops `pdf` mode (worker kind "pdf") to generate an
// ATS-optimized CV tailored to THIS offer → output/cv-… + marks the tracker.
// n is the tracker row number, or the report number when the report has no row:
// the job and CV Studio take it. The CV links take reportNum, because a row and
// its report can have different numbers.
export function GeneratePdfButton({ n, reportNum, company, onDisk }: { n: string; reportNum: number | null; company: string; onDisk: boolean }) {
  const { jobs, startJob } = useJobs();
  const t = useT();
  const router = useRouter();
  const listQuery = pipelineQuery(useSearchParams().toString());
  useEffect(() => {
    const onDone = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail : null;
      if (pdfJobRefreshesReport(detail, n)) router.refresh();
    };
    window.addEventListener("co-job-done", onDone);
    return () => window.removeEventListener("co-job-done", onDone);
  }, [n, router]);
  const jobQuery = listQuery ? `?${listQuery}` : "";
  const studioHref = `/pipeline/${encodeURIComponent(n)}/cv-studio${jobQuery}`;
  const viewHref = pdfViewHref(reportNum, company);
  const job = useMemo(
    () => jobs.filter((j) => j.kind === "pdf" && j.input === n).sort((a, b) => b.startedAt - a.startedAt)[0],
    [jobs, n],
  );
  const generate = () =>
    startJob({ title: t("CV PDF · {company}", { company }), subtitle: t("tailored for this role"), kind: "pdf", input: n, page: `/pipeline/${n}` });

  const state = pdfButtonState(job, onDisk);

  if (state.kind === "running")
    return (
      <Link href={`/jobs/${state.jobId}${jobQuery}`} className="inline-flex items-center justify-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-3 py-1 text-xs font-medium text-brand-text max-sm:min-h-[44px]">
        <Loader2 className="size-3.5 animate-spin" /> {t("Generating CV…")}
      </Link>
    );

  if (state.kind === "ready")
    return (
      <span className="inline-flex flex-wrap items-center gap-1">
        <a
          href={viewHref}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center justify-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-500/15 dark:text-emerald-400 max-sm:min-h-[44px]"
        >
          <FileText className="size-3.5" /> {t("View tailored CV")}
        </a>
        <CvPdfFileActions viewHref={viewHref} className={quietPill} />
        <Link
          href={studioHref}
          className="inline-flex items-center justify-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-3 py-1 text-xs font-medium text-brand-text transition-colors hover:bg-brand-soft/70 max-sm:min-h-[44px]"
        >
          <SlidersHorizontal className="size-3.5" /> {t("Review and customize")}
        </Link>
        <button
          onClick={generate}
          title={t("Regenerate the tailored CV")}
          className="inline-flex items-center justify-center rounded-full p-1 text-faint transition-colors hover:text-brand-text max-sm:min-h-[44px] max-sm:min-w-[44px]"
        >
          <RotateCcw className="size-3" />
        </button>
        <FailureNote failure={state.failure} jobQuery={jobQuery} />
      </span>
    );

  // Point-of-action cost affordance: generating a tailored CV runs the user's
  // AI (spends tokens). Surface it right on the trigger so cost is never a
  // surprise — the community's #1 pain (mirrors Explore's token-honesty).
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <button
        onClick={generate}
        className="inline-flex items-center justify-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]"
        title={t("Generate an ATS-optimized CV tailored to this role")}
      >
        <FileDown className="size-3.5" /> {t("Generate tailored CV (PDF)")}
      </button>
      <CostBadge kind="spend" size="xs" />
      <FailureNote failure={state.failure} jobQuery={jobQuery} />
    </span>
  );
}

function FailureNote({ failure, jobQuery }: { failure: PdfFailure; jobQuery: string }) {
  const t = useT();
  if (!failure) return null;
  return (
    <Link
      href={`/jobs/${failure.jobId}${jobQuery}`}
      role="alert"
      title={t("Open the run log")}
      className="inline-flex max-w-md items-start gap-1 text-xs text-red-700 hover:underline dark:text-red-400"
    >
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      <span>{t("CV not generated. {reason}", { reason: failure.reason })}</span>
    </Link>
  );
}
