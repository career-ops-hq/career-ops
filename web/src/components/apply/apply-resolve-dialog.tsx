"use client";

import { useState } from "react";
import { Send, Loader2, X, ExternalLink } from "lucide-react";
import { postingUrl } from "@/lib/posting-url.mjs";
import { useT } from "@/components/i18n-provider";

export type ApplyCandidate = {
  title: string;
  url: string;
  location: string;
  score: number;
};

export type ApplyResolveChoice = {
  status: "ambiguous" | "unresolved";
  reason?: string;
  candidates?: ApplyCandidate[];
  postingUrl?: string;
};

export function ApplyResolveDialog({
  n,
  choice,
  resolving,
  error,
  onChoose,
  onDismiss,
}: {
  n: string;
  choice: ApplyResolveChoice;
  resolving: boolean;
  error: string | null;
  onChoose: (url: string) => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const [pasted, setPasted] = useState("");
  const validPasted = postingUrl(pasted);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 pt-[10vh]"
      onClick={onDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("Choose the application form")}
        className="w-full max-w-lg rounded-2xl border border-border bg-surface p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg text-landing">
              {choice.status === "ambiguous"
                ? t("Which posting is this?")
                : t("Where should this apply?")}
            </h2>
            <p className="mt-1 text-sm text-muted">
              {choice.status === "ambiguous"
                ? t(
                    "LinkedIn hides the employer's application link, so this was matched against their careers board. Several postings match closely enough that picking for you could send this to the wrong role.",
                  )
                : t(
                    "LinkedIn hides the employer's application link and their careers board could not be matched automatically.",
                  )}
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t("Close")}
            className="rounded-md p-1 text-faint transition-colors hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        {choice.reason && <p className="mt-2 text-xs text-faint">{choice.reason}</p>}

        {!!choice.candidates?.length && (
          <ul className="mt-4 space-y-2">
            {choice.candidates.map((c) => (
              <li key={c.url}>
                <button
                  type="button"
                  onClick={() => onChoose(c.url)}
                  disabled={resolving}
                  className="w-full rounded-lg border border-border bg-bg/60 px-3 py-2 text-left transition-colors hover:border-brand/50 disabled:opacity-60"
                >
                  <span className="block text-sm text-foreground">{c.title}</span>
                  {c.location && <span className="mt-0.5 block text-xs text-muted">{c.location}</span>}
                  <span className="mt-1 block truncate font-mono text-[11px] text-faint">{c.url}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4">
          <label htmlFor={`apply-url-${n}`} className="text-xs text-muted">
            {t("Or paste the application link yourself")}
          </label>
          <input
            id={`apply-url-${n}`}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder="https://job-boards.greenhouse.io/acme/jobs/123"
            className="mt-1.5 w-full rounded-lg border border-border bg-bg/60 px-3 py-2 font-mono text-xs outline-none transition-colors placeholder:text-faint focus:border-brand/50"
          />
          {choice.postingUrl && (
            <a
              href={choice.postingUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex items-center gap-1 text-xs text-brand-text transition-colors hover:underline"
            >
              {t("Open the LinkedIn posting to find it")} <ExternalLink className="size-3" />
            </a>
          )}
        </div>

        {error && <p className="mt-2 text-xs text-rose-400">{error}</p>}

        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => validPasted && onChoose(validPasted)}
            disabled={resolving || !validPasted}
            className="inline-flex items-center gap-1.5 rounded-full bg-brand px-3.5 py-1.5 text-xs font-medium text-brand-foreground transition-colors hover:bg-brand-200 disabled:opacity-50"
          >
            {resolving ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}{" "}
            {t("Use this link")}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-full border border-border px-3.5 py-1.5 text-xs text-muted transition-colors hover:text-foreground"
          >
            {t("Cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
