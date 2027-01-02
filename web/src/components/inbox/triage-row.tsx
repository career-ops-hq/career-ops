"use client";

import { ageChipText } from "@/lib/inbox-age-chip.mjs";
import Link from "next/link";
import { AlertTriangle, Bookmark, BookmarkCheck, Loader2, X, CirclePause } from "lucide-react";
import type { AwaitingAge, InboxJob } from "@/lib/career-ops";
import type { AtsSource } from "@/lib/explore";
import { ATS_LABEL } from "@/lib/explore";
import { SENIORITY_LABEL, SENIORITY_ORDER, type Seniority } from "@/lib/inbox";
import { unscoredInboxHref } from "@/lib/posting-url.mjs";
import { Badge } from "@/components/ui/badge";
import { CompanyLogo } from "@/components/company-logo";
import { cn } from "@/lib/cn";
import { ageLabels } from "@/lib/home/awaiting-age.mjs";
import { canScoreInboxJob, inboxScoreTarget } from "@/lib/inbox-score-target.mjs";
import { useT } from "@/components/i18n-provider";
import { rich } from "@/lib/i18n/rich";
import type { T } from "@/lib/i18n";
import { inboxName } from "@/lib/inbox-name.mjs";
import { rowScoreState } from "@/lib/pipeline-health.mjs";

const ELIGIBILITY_WARNING = "Location may not be eligible from where you can work: verify";

export type RowScore = { score: number | null; tone: "good" | "warn" | "bad" | "muted"; jobId: string; running: boolean; reportN?: number | null; needsReview?: boolean; startedAt?: number; question?: string; failed?: boolean; error?: string };

function agoLabel(t: T, age: number | null): string | null {
  if (age == null) return null;
  if (age <= 0) return t("today");
  if (age === 1) return t("yesterday");
  if (age < 7) return t("{n}d ago", { n: age });
  if (age < 30) return t("{n}w ago", { n: Math.floor(age / 7) });
  return t("{n}mo ago", { n: Math.floor(age / 30) });
}

// One raw posting in the triage list. Shows ONLY cheap, free signals + an honest
// "not scored" (CRUDA) — never a fake match%. Once its shortlist eval finishes it
// flips to EVALUADA (a real A–F badge). Save→shortlist / Skip→hidden are free + undoable.
export function TriageRow({
  index,
  cursor,
  job,
  source,
  age,
  reason,
  seniority,
  eligibility,
  targetSeniority,
  scored,
  postingAge,
  scoreState,
  selected,
  shortlisted,
  onToggleSelect,
  onSave,
  onSkip,
}: {
  index: number;
  cursor: boolean;
  job: InboxJob;
  source: AtsSource | null;
  age: number | null;
  reason?: string;
  seniority?: Seniority | null;
  eligibility?: "ok" | "warn" | null;
  targetSeniority?: Seniority | null;
  scored?: RowScore;
  /** Days since found, days since posted, and the last open or closed check. */
  postingAge?: AwaitingAge;
  /** What the batch scorer last did with this posting. Absent: no run has taken it. */
  scoreState?: { state: string; detail: string; startedAt: string };
  selected: boolean;
  shortlisted: boolean;
  onToggleSelect: () => void;
  onSave: () => void;
  onSkip: () => void;
}) {
  const t = useT();
  const ago = agoLabel(t, age);
  const labels = postingAge ? ageLabels(postingAge) : null;
  const ageChip = ageChipText(t, ago, job.postedFromScan, postingAge?.foundDays != null);
  const target = inboxScoreTarget(scored);
  const evaluated = target.evaluated;
  const postingHref = unscoredInboxHref(job.url, evaluated);
  const name = inboxName(job);
  const title = (
    <>
      <span className="font-medium text-foreground">{name.company}</span>
      {name.role ? <span className="text-muted"> · {name.role}</span> : null}
    </>
  );
  // Zero-token warnings (never from an evaluation), complementing the fit reason:
  // a role scoped below the candidate's OWN target level from config/profile.yml.
  const seniorityMismatch =
    !!seniority && !!targetSeniority && SENIORITY_ORDER.indexOf(seniority) > SENIORITY_ORDER.indexOf(targetSeniority);

  return (
    <li
      data-triage-index={index}
      className={cn(
        "flex items-center gap-2.5 px-3 py-2.5 transition-colors sm:gap-3 sm:px-4",
        selected ? "bg-brand-soft/50" : "hover:bg-surface-hover",
        cursor && "ring-2 ring-inset ring-brand",
        evaluated && "opacity-95",
      )}
    >
      {/* multi-select — power-user batch to shortlist */}
      <input
        type="checkbox"
        checked={selected}
        onChange={onToggleSelect}
        aria-label={t("Select {company} {role}", { company: name.company, role: name.role })}
        className="size-4 shrink-0 accent-brand max-sm:min-h-[44px] max-sm:min-w-[24px]"
      />

      <CompanyLogo name={job.company} size={20} />

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          {postingHref ? (
            <a href={postingHref} target="_blank" rel="noreferrer" className="hover:text-brand-text">
              {title}
            </a>
          ) : (
            title
          )}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-faint">
          {job.location && (
            <span className="inline-flex items-center gap-0.5 truncate">
              {eligibility === "warn" && (
                <span role="img" aria-label={ELIGIBILITY_WARNING} title={ELIGIBILITY_WARNING} className="inline-flex shrink-0">
                  <AlertTriangle aria-hidden="true" className="size-3 text-amber-800 dark:text-amber-400" />
                </span>
              )}
              {job.location}
            </span>
          )}
          {/* Pay exactly as the scan recorded it. No estimate, and nothing when it is absent. */}
          {job.compensation && (
            <span data-testid="row-pay" title={t("Pay from the posting: {pay}", { pay: job.compensation })} className="max-w-full truncate rounded border border-border px-1 py-px font-medium text-muted sm:max-w-[16rem]">
              {job.compensation}
            </span>
          )}
          {seniorityMismatch && targetSeniority && seniority && (
            <span
              className="rounded bg-amber-500/10 px-1 py-px font-medium text-amber-800 dark:text-amber-400"
              title={`Below your ${SENIORITY_LABEL[targetSeniority]} target: likely not worth a score`}
            >
              {SENIORITY_LABEL[seniority]} ⚠
            </span>
          )}
          {source && <span className="rounded bg-surface-hover px-1 py-px font-medium text-muted">{ATS_LABEL[source]}</span>}
          {ageChip && <span>{ageChip}</span>}
          {labels && (
            <span data-testid="row-age" className="flex flex-wrap gap-x-2 tabular-nums">
              <span>{labels.found}</span>
              <span>{labels.posted}</span>
              <span className={cn("font-medium", postingAge?.open.state === "closed" ? "text-red-700 dark:text-red-400" : postingAge?.open.state === "open" ? "text-emerald-800 dark:text-emerald-400" : postingAge?.open.state === "uncertain" ? "text-amber-800 dark:text-amber-400" : undefined)}>{labels.open}</span>
            </span>
          )}
          {reason ? <span className="text-muted">{reason}</span> : null}
          {/* The wrapper stays mounted while polling swaps the chip, so the change is announced. */}
          <span role="status" className="contents">
            {!evaluated && <ScoreStateChip {...rowScoreState(scored, scoreState)} canRetry={canScoreInboxJob(scored)} />}
          </span>
        </p>
        {(job.needsUser || job.note) && (
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px]">
            {job.needsUser && (
              <span data-testid="row-needs-you" className="rounded bg-amber-500/10 px-1 py-px font-medium text-amber-800 dark:text-amber-400">
                {t("Needs you")}
              </span>
            )}
            {job.note && <span data-testid="row-note" className="text-muted">{job.note}</span>}
          </p>
        )}
      </div>

      {/* EVALUADA state (right-aligned, visually distinct from raw rows) */}
      {scored?.needsReview ? (
        <div className="flex shrink-0 items-center gap-1">
          <Link href={`/jobs/${scored.jobId}`} className="flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-400">
            <CirclePause className="size-3.5" /> {t("Needs review")}
          </Link>
          <button
            type="button"
            onClick={onSkip}
            title={t("Skip — hide from the inbox")}
            aria-label={t("Skip {company} {role}", { company: name.company, role: name.role })}
            className="inline-flex items-center justify-center rounded-md p-1 text-faint transition-colors hover:bg-surface-hover hover:text-foreground max-sm:min-h-[44px] max-sm:min-w-[44px]"
          >
            <X className="size-4" />
          </button>
        </div>
      ) : evaluated && target.href ? (
        <Link href={target.href} className="flex shrink-0 items-center gap-1.5 text-xs">
          {scored!.running ? (
            <>
              <Loader2 className="size-3.5 animate-spin text-brand-text" />
              <span className="text-brand-text max-sm:hidden">{t("Scoring…")}</span>
            </>
          ) : target.showScore ? (
            <Badge tone={scored!.tone}>{scored!.score}/5</Badge>
          ) : (
            <span className="text-brand-text">{t("Report")}</span>
          )}
        </Link>
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onSave}
            title={shortlisted ? t("In your shortlist") : t("Save to shortlist")}
            aria-pressed={shortlisted}
            className={cn(
              "inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px] max-sm:min-w-[44px]",
              shortlisted ? "text-brand-text" : "text-muted hover:bg-surface-hover hover:text-brand-text",
            )}
          >
            {shortlisted ? <BookmarkCheck className="size-4" /> : <Bookmark className="size-4" />}
            <span className="max-sm:hidden">{shortlisted ? t("Saved") : t("Save")}</span>
          </button>
          <button
            type="button"
            onClick={onSkip}
            title={t("Skip — hide from the inbox")}
            aria-label={t("Skip {company} {role}", { company: name.company, role: name.role })}
            className="inline-flex items-center justify-center rounded-md p-1 text-faint transition-colors hover:bg-surface-hover hover:text-foreground max-sm:min-h-[44px] max-sm:min-w-[44px]"
          >
            <X className="size-4" />
          </button>
        </div>
      )}
    </li>
  );
}

// Why a found role has no score. Four different situations used to read as
// the same "not scored": never tried, in progress, stopped, and failed.
// canRetry is false while a browser hold blocks Save, so the way on is its review.
function ScoreStateChip({ state, detail, canRetry }: { state: string; detail: string; canRetry: boolean }) {
  const t = useT();
  if (state === "failed") {
    return (
      <span className="basis-full text-red-700 [overflow-wrap:anywhere] dark:text-red-400">
        {rich(canRetry ? t("<b>Scoring failed.</b> Save it and score the shortlist to retry.") : t("<b>Scoring failed.</b> Open Needs review to continue."), { b: (chunk) => <span className="font-semibold">{chunk}</span> })}
        <span className="mt-0.5 line-clamp-3 text-muted" title={detail}>{t("Reason: {detail}", { detail: detail || t("the run ended in an error.") })}</span>
      </span>
    );
  }
  if (state === "unknown") return <span className="rounded bg-amber-500/15 px-1.5 py-px font-medium text-amber-800 dark:text-amber-400">{t("Scoring state unknown")}</span>;
  if (state === "scoring") return <span className="rounded bg-brand-soft px-1.5 py-px font-medium text-brand-text">{t("Scoring now")}</span>;
  if (state === "unconfirmed") return <span className="rounded bg-amber-500/15 px-1.5 py-px font-medium text-amber-800 dark:text-amber-400">{t("Scoring may have stopped")}</span>;
  if (state === "paused") return <span className="rounded bg-amber-500/15 px-1.5 py-px font-medium text-amber-800 dark:text-amber-400">{t("Scoring paused on a rate limit")}</span>;
  if (state === "held") {
    return (
      <span className="basis-full text-amber-800 [overflow-wrap:anywhere] dark:text-amber-400">
        <span className="font-semibold">{t("Held for review.")}</span>{detail ? ` ${t("Question: {detail}", { detail })}` : ""}
      </span>
    );
  }
  if (state === "skipped") {
    return (
      <span className="basis-full text-muted [overflow-wrap:anywhere]">
        <span className="font-semibold">{t("Closed without a score.")}</span>{detail ? ` ${t("Reason: {detail}", { detail })}` : ""}
      </span>
    );
  }
  // An outline takes no layout height, so an unscored row stays as tall as a plain one.
  return <span className="rounded px-1.5 text-muted outline-1 -outline-offset-1 outline-dashed outline-border">{t("Not scored yet")}</span>;
}
