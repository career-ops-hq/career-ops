"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { useT } from "@/components/i18n-provider";

type AddUrlAnswer = { ok: true; added: boolean; url: string; linkedIn: boolean; message: string } | { ok: false; error?: string };

// "Add a job URL" on the Pipeline page (#8752). The server strips tracking
// params, reads LinkedIn URLs with the core's own module and writes through the
// scanner's appendToPipeline(); this form only posts the text it was given.
// No evaluation and no fetch of the posting: the row waits in the inbox.
export function PipelineAddUrl() {
  const t = useT();
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);

  async function add() {
    const value = url.trim();
    if (!value || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/pipeline/add-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: value }),
      });
      const data = (await res.json().catch(() => null)) as AddUrlAnswer | null;
      if (!data || !data.ok) {
        setStatus({ text: (data && !data.ok && data.error) || t("Could not add it to the pipeline."), error: true });
        return;
      }
      // Only clear what was sent: the field is read-only in flight, but keep
      // the rule explicit so a later change cannot erase a newer paste.
      setUrl((current) => (current.trim() === value ? "" : current));
      setStatus({ text: data.message, error: false });
      if (data.added) router.refresh();
    } catch {
      setStatus({ text: t("Could not reach career-ops to add it to the pipeline."), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3">
      <form
        className="flex max-w-xl items-center gap-2 rounded-full border border-border bg-surface/70 py-1 pl-4 pr-1 focus-within:border-brand/50"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          type="text"
          inputMode="url"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            if (status) setStatus(null);
          }}
          placeholder={t("Paste a job posting URL…")}
          aria-label={t("Job posting URL to add to the inbox")}
          aria-invalid={status?.error || undefined}
          readOnly={busy}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none placeholder:text-faint"
        />
        <button
          type="submit"
          disabled={busy || !url.trim()}
          title={t("Saves the posting to your Inbox. No evaluation, no tokens.")}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand-text disabled:opacity-60"
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
          <span className="max-sm:sr-only">{t("Add to inbox")}</span>
        </button>
      </form>
      {status && (
        <p role={status.error ? "alert" : "status"} className={status.error ? "mt-1 text-xs text-red-500" : "mt-1 text-xs text-faint"}>
          {status.text}
        </p>
      )}
    </div>
  );
}
