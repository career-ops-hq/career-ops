"use client";

import { useId, useRef, useState } from "react";
import { Loader2, Pin, PinOff, X } from "lucide-react";
import { localISODate, type CadenceEntry } from "@/lib/followups";
import { cn } from "@/lib/cn";
import { Modal } from "@/components/ui/modal";
import { useT } from "@/components/i18n-provider";

/** Local today + N days, as YYYY-MM-DD. */
function plusDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return localISODate(d);
}

// Pin a custom NEXT follow-up date for one application — overrides the
// computed cadence (even revives a cold one) until a follow-up is logged after
// the pin, which resumes the normal schedule. POST/DELETE /api/followups/override.
export function NextDateDialog({
  entry,
  onClose,
  onChanged,
}: {
  entry: Pick<CadenceEntry, "num" | "company"> &
    Partial<Pick<CadenceEntry, "role" | "nextFollowupDate" | "nextOverride">>;
  onClose: () => void;
  onChanged: () => void;
}) {
  const today = localISODate();
  const [date, setDate] = useState(() =>
    entry.nextFollowupDate && entry.nextFollowupDate > today ? entry.nextFollowupDate : plusDays(3),
  );
  const [busy, setBusy] = useState<"set" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const t = useT();

  const call = async (method: "POST" | "DELETE", body: Record<string, unknown>, kind: "set" | "clear") => {
    setBusy(kind);
    setError(null);
    try {
      const res = await fetch("/api/followups/override", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(typeof j.error === "string" ? j.error : t("Could not update the pin."));
        setBusy(null);
        return;
      }
      onChanged();
      onClose();
    } catch {
      setError(t("Could not update the pin."));
      setBusy(null);
    }
  };

  const inputCls =
    "w-full rounded-md border border-border bg-surface/60 px-3 py-2 text-sm outline-none transition-colors placeholder:text-faint focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand/40";

  return (
    <Modal
      isOpen
      onClose={onClose}
      labelledBy={`${id}-title ${id}-subtitle`}
      initialFocusRef={dateRef}
      overlayClassName="bg-black/50 backdrop-blur-none"
      panelClassName="max-w-sm p-5 shadow-xl"
    >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={`${id}-title`} className="font-display text-lg">{t("Pin next follow-up")}</h2>
            <p id={`${id}-subtitle`} className="mt-0.5 text-sm text-muted">
              {entry.company} · {entry.role} <span className="text-faint">(#{entry.num})</span>
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label={t("Close")} className="rounded p-1 text-faint transition hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void call("POST", { appNum: entry.num, date }, "set");
          }}
          className="mt-4 space-y-3"
        >
          <label className="block text-xs font-medium text-muted">
            {t("Next follow-up date")}
            <input ref={dateRef} type="date" required value={date} min={today} onChange={(e) => setDate(e.target.value)} className={cn(inputCls, "mt-1")} />
          </label>
          <div className="flex gap-2">
            {[3, 7, 14].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setDate(plusDays(n))}
                className={cn(
                  "rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium transition-colors hover:bg-surface-hover",
                  date === plusDays(n) && "border-brand/50 bg-brand-soft text-brand-text",
                )}
              >
                {t("+{n} days", { n })}
              </button>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-faint">
            {t("Overrides the computed schedule until you log a follow-up, which resumes the normal cadence.")}
          </p>
          {error && <p role="alert" className="break-words text-xs text-red-500">{error}</p>}
          <div className="flex items-center justify-end gap-2 pt-1">
            {entry.nextOverride && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void call("DELETE", { appNum: entry.num }, "clear")}
                className="mr-auto inline-flex items-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium text-muted transition-colors hover:text-red-500 disabled:pointer-events-none disabled:opacity-60"
                title={t("Currently pinned to {date}", { date: entry.nextOverride })}
              >
                {busy === "clear" ? <Loader2 className="size-3.5 animate-spin" /> : <PinOff className="size-3.5" />} {t("Clear pin")}
              </button>
            )}
            <button type="button" onClick={onClose} className="rounded-md px-3 py-2 text-sm text-muted transition hover:text-foreground">
              {t("Cancel")}
            </button>
            <button
              type="submit"
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-2 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200 disabled:pointer-events-none disabled:opacity-60"
            >
              {busy === "set" ? <Loader2 className="size-3.5 animate-spin" /> : <Pin className="size-3.5" />} {t("Pin date")}
            </button>
          </div>
        </form>
    </Modal>
  );
}
