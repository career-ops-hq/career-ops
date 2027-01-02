"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2, Loader2 } from "lucide-react";
import { useT } from "@/components/i18n-provider";

// disc#9: remove a bogus tracker row (e.g. a job marked Evaluated after the CLI
// errored mid-run). Hard delete via the core write-gate (/api/tracker/delete →
// tracker.mjs delete), behind a confirm. The soft option (status → Discarded) lives
// in StatusSelect and stays for real-but-passed applications.
// `rowIdentity` is the hash of the row the page shows, computed when it rendered, or
// null when that row couldn't be found in the tracker.
export function DeleteFromTracker({ n, rowIdentity }: { n: string; rowIdentity: string | null }) {
  const router = useRouter();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [orphan, setOrphan] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // Rows carrying this number when there are several (#49): the delete is refused.
  const [matches, setMatches] = useState<number | null>(null);
  // The tracker the refused run read, so the CLI hint names the same file.
  const [tracker, setTracker] = useState("");
  // The previewed row's hash, sent with the confirm so only that row is deleted.
  const [expectRow, setExpectRow] = useState<string | null>(null);
  // Each opening's dry run gets a number; a reply to an earlier opening is ignored.
  const attempt = useRef(0);

  // A 409 carrying `matches`: the number is on several rows and nothing was removed.
  function showAmbiguous(d: { matches?: unknown; tracker?: unknown }): boolean {
    if (typeof d.matches !== "number") return false;
    setMatches(d.matches);
    setTracker(typeof d.tracker === "string" ? d.tracker : "");
    return true;
  }

  async function openConfirm() {
    setOpen(true);
    setErr("");
    setOrphan(null);
    setMatches(null);
    setExpectRow(null);
    const current = ++attempt.current;
    try {
      const r = await fetch("/api/tracker/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n, dryRun: true }),
      });
      const d = await r.json().catch(() => ({}));
      if (current !== attempt.current) return;
      if (!r.ok) {
        if (showAmbiguous(d)) return;
        setErr(d.error || t("This row can’t be removed."));
        return;
      }
      setOrphan(d.orphanReport ?? null);
      if (typeof d.expectRow !== "string" || rowIdentity === null) {
        // Either the CLI couldn't parse the row, or the page couldn't tell which row it
        // shows. Deleting it unpinned could hit another row.
        setErr(t("This page can’t be matched to a row in your tracker, so nothing can be removed from here. Reload the page and try again."));
        return;
      }
      if (d.expectRow !== rowIdentity) {
        // The number now belongs to another row, or this one was edited.
        setErr(t("This row changed after you opened this page, so nothing was removed. Reload the page and try again."));
        return;
      }
      setExpectRow(d.expectRow);
    } catch {
      if (current === attempt.current) setErr(t("Couldn’t reach the tracker."));
    }
  }

  async function confirmDelete() {
    // Delete only the row the preview showed; the button stays disabled until then.
    if (!expectRow) return;
    // A preview still in flight is older than this delete: ignore its reply.
    attempt.current++;
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/tracker/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n, expectRow }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        // A duplicate can appear after the dry run: show the same guidance.
        if (!showAmbiguous(d)) {
          if (r.status === 409 && d.stale === true) {
            // The hash no longer matches, so a retry can't work.
            setExpectRow(null);
            setErr(t("This row changed after you opened this page, so nothing was removed. Reload the page and try again."));
          } else {
            setErr(d.error || t("Delete failed."));
          }
        }
        setBusy(false);
        return;
      }
      // Row is gone — leave the (now-orphaned) report page for the pipeline.
      router.push("/pipeline");
      router.refresh();
    } catch {
      setErr(t("Delete failed."));
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={openConfirm}
        className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs text-muted max-sm:min-h-[44px] transition-colors hover:border-red-400/50 hover:text-red-500"
      >
        <Trash2 className="size-3.5" /> {t("Remove from tracker")}
      </button>
    );
  }

  if (matches !== null) {
    return (
      <div className="rounded-lg border border-red-400/30 bg-red-500/[0.06] p-3 text-xs">
        <p className="font-medium text-foreground">
          {t("Application #{n} is on {count} rows in your tracker, so nothing was removed.", { n, count: matches })}
        </p>
        <p className="mt-1 text-muted">
          {t("From your career-ops folder, run {command} in a terminal to list those rows, then pick one with --expect-row.", {
            command: `node tracker.mjs delete --num ${n} --dry-run`,
          })}
        </p>
        {tracker && (
          <p className="mt-1 text-muted">
            {t("The dashboard read {file}. If your terminal uses a different data root, set CAREER_OPS_TRACKER to that file first.", {
              file: tracker,
            })}
          </p>
        )}
        <div className="mt-2.5 flex gap-2">
          <button
            onClick={() => setOpen(false)}
            className="rounded-md border border-border px-2.5 py-1 text-muted max-sm:min-h-[44px] transition-colors hover:text-foreground"
          >
            {t("Close")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-red-400/30 bg-red-500/[0.06] p-3 text-xs">
      <p className="font-medium text-foreground">{t("Permanently remove application #{n} from your tracker?", { n })}</p>
      <p className="mt-1 text-muted">
        {t("This can’t be undone.")}{orphan ? ` ${t("Its report file ({file}) is left on disk.", { file: orphan })}` : ""}
      </p>
      {err && <p className="mt-1.5 text-red-500">{err}</p>}
      <div className="mt-2.5 flex gap-2">
        <button
          disabled={busy || !expectRow}
          onClick={confirmDelete}
          className="inline-flex items-center gap-1.5 rounded-md bg-red-500 px-2.5 py-1 font-medium max-sm:min-h-[44px] text-white transition-colors hover:bg-red-600 disabled:opacity-50"
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />} {t("Delete")}
        </button>
        <button
          disabled={busy}
          onClick={() => setOpen(false)}
          className="rounded-md border border-border px-2.5 py-1 text-muted max-sm:min-h-[44px] transition-colors hover:text-foreground disabled:opacity-50"
        >
          {t("Cancel")}
        </button>
      </div>
    </div>
  );
}
