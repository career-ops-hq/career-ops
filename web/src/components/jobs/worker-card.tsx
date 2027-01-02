"use client";

import { useEffect, useState } from "react";
import { Check, X, Loader2, AlertTriangle, CirclePause } from "lucide-react";
import type { Job } from "@/components/jobs/job-store";
import { workerIdentity } from "@/lib/worker-feedback.mjs";
import { evaluationGateForJob, jobStateLabel } from "@/lib/job-gate.mjs";
import { jobErrorHint } from "@/lib/job-error-hint.mjs";
import { cn } from "@/lib/cn";
import { isFencingNotice } from "@/lib/fencing-notice.mjs";
import { useT } from "@/components/i18n-provider";
import type { T } from "@/lib/i18n";

// Humanize raw agent tool names into what the user actually cares about, so a
// multi-minute evaluation reads as progress instead of a cryptic tool dump (#8).
function humanizeStep(t: T, label: string): string {
  switch (label) {
    case "WebFetch":
      return t("Reading the posting");
    case "WebSearch":
      return t("Searching the web");
    case "Read":
      return t("Reading your CV & profile");
    case "Glob":
    case "Grep":
      return t("Looking through your files");
    case "Write":
      return t("Writing the report");
    case "Edit":
    case "NotebookEdit":
      return t("Updating the report");
    case "Bash":
      return t("Saving to your tracker");
    case "TodoWrite":
      return t("Planning the steps");
    case "Task":
      return t("Working");
    default:
      return label;
  }
}

// The unfenced-runtime notice is emitted as the run's FIRST step, before the CLI
// produces any output — and this card renders only the newest step, so it would be
// displaced within a second of the run starting. Scan the whole list instead, and
// render it in the sticky slot below, the same shape jobErrorHint already uses.
// Returns the notice ITSELF, not a boolean. There are two shapes — a runtime that
// cannot be restricted at all, and one only partly restricted — and a card that
// matched either then printed one hardcoded sentence told a sandboxed Codex run it
// "ran with its default access", which is false. Rendering what the route emitted
// keeps one source for the wording and cannot misdescribe a level (#2507).
function fencingNotice(job: Job): string | undefined {
  return job.steps.find((s) => isFencingNotice(s.label))?.label;
}

const fmtElapsed = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const fmtTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);

// Tick once a second WHILE running so a long evaluation visibly counts up (never
// looks frozen). Stops re-rendering as soon as the job settles.
function useElapsed(running: boolean, startedAt: number): number {
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running, startedAt]);
  return Math.max(0, now - startedAt);
}

// The ONE worker card — a pure function of a Job. Rendered in three surfaces:
// the sidebar tray (variant="tray", inside WorkerPills' Link), inline in the
// assistant chat (variant="inline"), and conceptually the /jobs/[id] timeline.
// Keeping it single is what guarantees the human UI and the agentic UI stay
// visually identical. TONE + pillTone live here (the canonical source).

export const TONE = {
  good: { bar: "bg-emerald-500/70", chip: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400", icon: "text-emerald-500" },
  warn: { bar: "bg-amber-500/70", chip: "bg-amber-500/15 text-amber-800 dark:text-amber-400", icon: "text-amber-500" },
  bad: { bar: "bg-red-400/70", chip: "bg-red-500/15 text-red-700 dark:text-red-400", icon: "text-red-400" },
  muted: { bar: "bg-zinc-400/50", chip: "bg-surface-hover text-muted", icon: "text-zinc-400" },
} as const;

export function pillTone(j: Job): keyof typeof TONE {
  if (j.status === "gated" || evaluationGateForJob(j)) return "warn";
  if (j.status === "error") return "bad";
  if (j.status === "done") return j.result?.tone ?? "muted";
  return "muted";
}

export function WorkerCard({
  job,
  variant = "tray",
  trailing,
}: {
  job: Job;
  variant?: "tray" | "inline";
  trailing?: React.ReactNode;
}) {
  const t = useT();
  const gate = evaluationGateForJob(job);
  const tone = TONE[pillTone(job)];
  const running = job.status === "running";
  const elapsed = useElapsed(running, job.startedAt);
  const rawLast = job.steps[job.steps.length - 1]?.label;
  const last = rawLast ? humanizeStep(t, rawLast) : undefined;
  const bottom = gate?.message || (job.status === "done" && job.result?.summary ? job.result.summary : last);
  const inline = variant === "inline";
  const hasScore = job.status === "done" && job.result?.score != null;
  const errorHint = jobErrorHint(job);
  const fencing = fencingNotice(job);
  const tokens = job.status === "done" || job.status === "gated" ? job.cost?.tokens ?? 0 : 0;

  return (
    <div role="group" aria-label={workerIdentity(job)} className={cn(inline && "rounded-xl border border-border bg-surface/60 p-2.5")}>
      <div className="flex items-center gap-2">
        {job.status === "running" ? (
          <Loader2 className="size-3 shrink-0 animate-spin text-brand-text" />
        ) : gate || job.status === "gated" ? (
          <CirclePause className="size-3 shrink-0 text-amber-500" />
        ) : job.status === "error" ? (
          <AlertTriangle className={cn("size-3 shrink-0", tone.icon)} />
        ) : (
          <Check className={cn("size-3 shrink-0", tone.icon)} />
        )}
        <span className={cn("truncate font-medium", inline ? "text-sm" : "text-xs")}>{job.title}</span>
        {hasScore && (
          <span
            className={cn(
              "ml-auto shrink-0 rounded px-1 py-0.5 font-semibold tabular-nums",
              inline ? "text-xs" : "text-[10px]",
              tone.chip,
            )}
          >
            {job.result!.score}
          </span>
        )}
        {trailing != null && (
          <span className={cn("shrink-0", hasScore ? "ml-1" : "ml-auto")}>{trailing}</span>
        )}
      </div>
      <div className={cn("mt-1 text-muted", inline ? "text-xs" : "text-[10px]")}>
        {job.subtitle && <span>{job.subtitle} · </span>}{jobStateLabel(job)}
      </div>
      <div className={cn("mt-1.5 w-full overflow-hidden rounded-full bg-surface-hover", inline ? "h-1.5" : "h-1")}>
        {job.status === "running" ? (
          <div className="job-indeterminate h-full w-full" />
        ) : (
          <div className={cn("h-full w-full rounded-full", tone.bar)} />
        )}
      </div>
      {(bottom || running) && (
        <div className={cn("mt-1 truncate text-faint", inline ? "text-xs" : "text-[10px]")}>
          {running ? `${last ?? t("Working")} · ${fmtElapsed(elapsed)}` : bottom}
        </div>
      )}
      {errorHint && (
        <div className={cn("mt-1 text-amber-800 dark:text-amber-400", inline ? "text-xs" : "text-[10px]")}>
          {errorHint.text}
        </div>
      )}
      {fencing && (
        <div className={cn("mt-1 text-amber-800 dark:text-amber-400", inline ? "text-xs" : "text-[10px]")}>
          {fencing}
        </div>
      )}
      {tokens > 0 && (
        <div className={cn("mt-1 text-faint tabular-nums", inline ? "text-xs" : "text-[10px]")}>
          {t("{count} tokens", { count: fmtTokens(tokens) })}{job.cost?.usd != null ? ` · $${job.cost.usd.toFixed(2)}` : ""}
        </div>
      )}
    </div>
  );
}

// Re-exported icon used by callers that compose their own trailing affordances.
export { X as DismissIcon };
