"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, FileText, X } from "lucide-react";
import { usePipeline } from "@/components/pipeline/pipeline-provider";
import { jobResultTargets } from "@/lib/job-result-actions.mjs";
import { durabilityNotice, queueInboxSkip } from "@/lib/inbox-skip-client.mjs";
import { saveStatus } from "@/lib/pipeline-status.mjs";
import type { Job } from "./job-store";

const actionClass = "inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50";

export function JobResultActions({ job, query }: { job: Job; query: string }) {
  const { applications, inbox, loading, refetch } = usePipeline();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const saving = useRef(false);
  const skipChain = useRef(new Map<string, Promise<void>>());

  // A run completed on this same page may have just written a tracker row.
  useEffect(() => { refetch(); }, [job.id, refetch]);

  const { posting, reportId, discard, skipUrl } = jobResultTargets(job, applications, inbox);
  const showDecision = !loading && !notice && Boolean(discard || skipUrl);
  const reportHref = !loading && reportId !== null ? `/pipeline/${reportId}${query ? `?${query}` : ""}` : "";
  if (!posting && !reportHref && !showDecision && !notice && !error) return null;

  async function decide() {
    if (saving.current || !showDecision) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      if (discard) {
        await saveStatus(discard, discard.status, "Discarded");
        setNotice("Application discarded.");
      } else if (skipUrl) {
        const unsynced = await queueInboxSkip(skipChain.current, skipUrl, true);
        // Skipped in the file; a write that could not be synced to disk is a
        // warning beside that success, not an error that hides it.
        const warning = durabilityNotice(unsynced);
        setNotice(warning ? `Posting skipped in the inbox. ${warning}` : "Posting skipped in the inbox.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the change. Please try again.");
    } finally {
      setBusy(false);
      saving.current = false;
      refetch();
    }
  }

  return (
    <section aria-label="Evaluation actions" className="mt-4">
      <div className="flex flex-wrap gap-2">
        {reportHref && <Link href={reportHref} className={actionClass}><FileText className="size-4" aria-hidden="true" /> Open report</Link>}
        {posting && <a href={posting} target="_blank" rel="noreferrer" className={actionClass}><ExternalLink className="size-4" aria-hidden="true" /> Open posting</a>}
        {showDecision && (
          <button type="button" onClick={() => void decide()} disabled={busy} className={actionClass}>
            <X className="size-4" aria-hidden="true" /> {busy ? "Saving…" : discard ? "Discard application" : "Skip inbox posting"}
          </button>
        )}
      </div>
      {notice && <p role="status" className="mt-2 text-sm text-muted">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</p>}
    </section>
  );
}
