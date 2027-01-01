"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, ListChecks, FileCheck2, Zap } from "lucide-react";
import { useJobs } from "@/components/jobs/job-store";
import { usePipeline } from "@/components/pipeline/pipeline-provider";
import { CostBadge } from "@/components/cost/cost-badge";
import { dispatch, type ActionCtx, type DoneInfo } from "@/app/actions/registry";
import { estimateRunCost } from "@/lib/run-cost-estimate.mjs";
import { pipelineWait } from "@/lib/pipeline-ready.mjs";

// The self-serve "Actions" panel. Every button dispatches through the SAME
// registry the assistant uses (single source of truth), so the human UI and the
// agentic UI can never drift. Deterministic ops (green) run plain-Node scripts and
// are safe to run unattended; gated ops (spend) pass through a confirm first.
//
// No per-user branching: it reads only the shared registry + the live pipeline
// snapshot, so it renders identically for every data dir.

type ActionButton = { id: string; label: string; hint: string; icon: React.ComponentType<{ className?: string }> };

const DETERMINISTIC: ActionButton[] = [
  { id: "archivePostings", label: "Archive postings", hint: "Save a copy of each posting not scored yet", icon: Archive },
];

const GATED: ActionButton[] = [
  { id: "backfillScores", label: "Score the backlog", hint: "Score every found role that has no score yet", icon: ListChecks },
  { id: "cvReview", label: "CV review", hint: "Check your CV for applicant-tracking parsers, then review it", icon: FileCheck2 },
];

type Confirm = { actionId: string; summary: string; run: () => DoneInfo | Promise<DoneInfo> };

export function ActionsPanel() {
  const { startJob, jobs } = useJobs();
  const { inbox, applications, loaded, failed, refetch } = usePipeline();
  const router = useRouter();
  const [note, setNote] = useState<string>("");
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // The confirm card keeps its ctx, so the job lookup reads the live list.
  const jobsRef = useRef(jobs);
  const archivePending = useRef(false);
  useEffect(() => {
    jobsRef.current = jobs;
    archivePending.current = false;
  }, [jobs]);

  // Read the pipeline again when a worker finishes, so a scored role drops out.
  const archiving = jobs.some((j) => j.kind === "archive" && j.status === "running");
  const finished = jobs.filter((j) => j.status !== "running").length;
  useEffect(() => {
    refetch();
  }, [finished, refetch]);

  function buildCtx(): ActionCtx {
    return {
      followupsEnabled: true,
      push: (p) => router.push(p),
      replace: (p) => router.replace(p),
      startJob,
      archivePending,
      estimateCost: (kind, count) => estimateRunCost(jobsRef.current, kind, count),
      isRunning: (kind) => jobsRef.current.some((j) => j.kind === kind && j.status === "running"),
      inbox,
      applications,
      jobForUrl: (url) => jobsRef.current.filter((j) => j.kind === "evaluate" && j.input === url).sort((a, b) => b.startedAt - a.startedAt)[0],
      rememberFact: async () => "This was NOT saved to your profile: this panel cannot save it.",
      writeStatus: () => {},
      setApplyField: () => false,
      startApply: () => {},
    };
  }

  function onClick(actionId: string) {
    setNote("");
    const wait = pipelineWait(actionId, { loaded, failed });
    if (wait) {
      setConfirm(null);
      setNote(wait);
      refetch();
      return;
    }
    const res = dispatch(actionId, {}, buildCtx());
    if (res.status === "confirm") {
      setConfirm({ actionId, summary: res.summary, run: () => res.run() });
    } else if (res.status === "ignored") {
      setNote(res.note ?? "Nothing to do.");
      setConfirm(null);
    } else {
      // done — the worker tray shows progress; nudge server snapshots to refetch.
      setConfirm(null);
      setNote("Started — watch it in the Workers tray.");
      setTimeout(() => {
        router.refresh();
        refetch();
      }, 400);
    }
  }

  async function acceptConfirm() {
    if (!confirm) return;
    setConfirm(null);
    const info = await confirm.run();
    setNote(info.note ?? "Started — watch it in the Workers tray.");
    setTimeout(() => {
      router.refresh();
      refetch();
    }, 400);
  }

  return (
    <section className="mt-10">
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
        <Zap className="size-4 text-brand-text" />
        <h2 className="text-sm font-semibold uppercase tracking-[0.16em] text-muted">Actions</h2>
        <span className="text-xs text-faint">Maintenance jobs you can run by hand</span>
      </div>

      <div className="rounded-2xl border border-border bg-surface/30 p-4">
        <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs font-medium uppercase tracking-wider text-muted">Automatic</span>
          <CostBadge kind="free" size="xs" />
          <span className="text-xs text-faint">No AI tokens. Safe to run anytime.</span>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-3">
          {DETERMINISTIC.map((b) => (
            <ActionCard key={b.id} button={b} disabled={archiving} onClick={() => onClick(b.id)} />
          ))}
        </div>

        <div className="mb-2 mt-5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs font-medium uppercase tracking-wider text-muted">Uses your AI</span>
          <CostBadge kind="spend" size="xs" />
          <span className="text-xs text-faint">Spends AI tokens. Asks before it starts.</span>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-3">
          {GATED.map((b) => (
            <ActionCard key={b.id} button={b} onClick={() => onClick(b.id)} />
          ))}
        </div>

        {confirm && (
          <div className="mt-4 rounded-xl border border-brand/40 bg-brand/5 px-4 py-3">
            <p className="text-sm text-foreground">{confirm.summary}</p>
            <div className="mt-2.5 flex gap-2">
              <button
                onClick={acceptConfirm}
                className="rounded-full bg-brand px-4 py-1.5 text-sm font-medium text-brand-foreground transition hover:bg-brand-200"
              >
                Run it
              </button>
              <button
                onClick={() => {
                  setConfirm(null);
                  setNote("Cancelled.");
                }}
                className="rounded-full border border-border px-4 py-1.5 text-sm font-medium text-foreground transition hover:border-brand/40"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {note && !confirm && <p className="mt-3 text-xs text-faint">{note}</p>}
      </div>
    </section>
  );
}

function ActionCard({ button, onClick, disabled }: { button: ActionButton; onClick: () => void; disabled?: boolean }) {
  const Icon = button.icon;
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="group flex flex-col items-start gap-1.5 rounded-xl border border-border bg-surface/60 px-4 py-3 text-left transition hover:border-brand/40 hover:bg-surface max-sm:min-h-[44px] disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Icon className="size-4 text-brand-text/80 transition group-hover:text-brand-text" />
        {button.label}
      </span>
      <span className="text-xs text-faint">{button.hint}</span>
    </button>
  );
}
