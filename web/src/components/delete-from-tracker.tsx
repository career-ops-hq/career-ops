"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2, Loader2 } from "lucide-react";
import { useT } from "@/components/i18n-provider";
import { deleteOutcome, otherReportsMessage, reportLeftMessage } from "@/lib/report-left-message.mjs";

// disc#9: remove a bogus tracker row (e.g. a job marked Evaluated after the CLI
// errored mid-run). Hard delete via the core write-gate (/api/tracker/delete →
// tracker.mjs delete), behind a confirm. The soft option (status → Discarded) lives
// in StatusSelect and stays for real-but-passed applications.
export function DeleteFromTracker({ n }: { n: string }) {
  const router = useRouter();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [orphan, setOrphan] = useState<string | null>(null);
  const [removeReport, setRemoveReport] = useState(false);
  const [left, setLeft] = useState<{ reason: string; files: string[]; others: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function openConfirm() {
    setOpen(true);
    setErr("");
    setOrphan(null);
    setRemoveReport(false);
    setLeft(null);
    try {
      const r = await fetch("/api/tracker/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n, dryRun: true }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setErr(d.error || t("This row can’t be removed."));
        return;
      }
      setOrphan(d.orphanReport ?? null);
    } catch {
      setErr(t("Couldn’t reach the tracker."));
    }
  }

  async function confirmDelete() {
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/tracker/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n, deleteReport: removeReport, report: removeReport ? orphan ?? undefined : undefined }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setErr(d.error || t("Delete failed."));
        setBusy(false);
        return;
      }
      // The row is gone. If the report was asked for and stayed behind, say so
      // here: the delete control went with the row, so sending the user back to
      // repeat a delete that already happened would be wrong.
      const outcome = deleteOutcome({
        removeReport,
        reportRemoved: !!d.reportRemoved,
        reportRemoveReason: d.reportRemoveReason,
        reportsKept: d.reportsKept,
        // The route names the report from the delete itself. The row can have
        // changed since the dialog previewed it, and the panel has to name the
        // file that is really there; the previewed path stays the consent.
        orphan: typeof d.orphanReport === "string" ? d.orphanReport : orphan,
      });
      if ("panel" in outcome) {
        setBusy(false);
        setLeft(outcome.panel);
        return;
      }
      router.push("/pipeline");
      router.refresh();
    } catch {
      setErr(t("Delete failed."));
      setBusy(false);
    }
  }

  if (left) {
    return (
      <div className="rounded-lg border border-amber-400/30 bg-amber-500/[0.06] p-3 text-xs">
        <p className="text-foreground">
          {t(reportLeftMessage(left.reason, left.files), {
            n,
            file: left.files.length > 1 ? left.files.join(", ") : left.files[0] ?? orphan ?? "",
          })}
        </p>
        {left.others.length > 0 && <p className="mt-1 text-muted">{t(otherReportsMessage(), { file: left.others.join(", ") })}</p>}
        <button
          onClick={() => {
            router.push("/pipeline");
            router.refresh();
          }}
          className="mt-2 rounded-md border border-border px-2.5 py-1 text-muted max-sm:min-h-[44px] transition-colors hover:text-foreground"
        >
          {t("Go to the pipeline")}
        </button>
      </div>
    );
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

  return (
    <div className="rounded-lg border border-red-400/30 bg-red-500/[0.06] p-3 text-xs">
      <p className="font-medium text-foreground">{t("Permanently remove application #{n} from your tracker?", { n })}</p>
      <p className="mt-1 text-muted">
        {t("This can’t be undone.")}
        {orphan
          ? ` ${removeReport ? t("Its report file ({file}) is deleted too.", { file: orphan }) : t("Its report file ({file}) is left on disk.", { file: orphan })}`
          : ""}
      </p>
      {orphan && (
        <label className="mt-2 flex items-start gap-2 text-muted">
          <input
            type="checkbox"
            checked={removeReport}
            onChange={(event) => setRemoveReport(event.target.checked)}
            className="mt-0.5 size-3.5"
          />
          <span>{t("Also delete the report file")}</span>
        </label>
      )}
      {err && <p className="mt-1.5 text-red-500">{err}</p>}
      <div className="mt-2.5 flex gap-2">
        <button
          disabled={busy}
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
