"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { NotebookPen } from "lucide-react";
import { useT } from "@/components/i18n-provider";

const MAX_LENGTH = 4000;

type NoteProps = {
  id: string;
  /** "" for the note about the whole role. */
  requirement: string;
  /** The report this note belongs to (matchRevision). */
  revision: string;
  saved: string;
  unreadable: boolean;
};

/** One "What I did" note. Saving writes a file under documents/notes/ and nothing else. */
export function MatchNote({ id, requirement, revision, saved: initial, unreadable }: NoteProps) {
  const t = useT();
  const [shown, setShown] = useState({ revision, initial, saved: initial });
  const { saved } = shown;
  const [draft, setDraft] = useState<string | null>(null);
  // A refresh can bring another report, or a note saved in another tab. An open draft
  // keeps what it was written for: saving it is then refused, and the text stays in the box.
  if (draft === null && (shown.revision !== revision || shown.initial !== initial)) setShown({ revision, initial, saved: initial });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const open = draft !== null;
  useEffect(() => {
    if (open) field.current?.focus();
    else if (wasOpen.current) toggle.current?.focus();
    wasOpen.current = open;
  }, [open]);

  if (unreadable) {
    return <p className="text-xs text-red-700 dark:text-red-400">{t("The saved note could not be read. Check documents/notes/.")}</p>;
  }

  const save = async () => {
    if (draft === null || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/match-notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, requirement, revision: shown.revision, text: draft, before: saved }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || typeof result?.text !== "string") {
        setError(typeof result?.error === "string" ? result.error : t("The note was not saved. Please try again."));
        return;
      }
      setShown({ ...shown, saved: result.text });
      setDraft(null);
    } catch {
      setError(t("The note was not saved. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const name = requirement ? t("What I did") : t("Anything else the report missed");
  const label = requirement ? t("What I did: {requirement}", { requirement }) : name;

  if (!open) {
    return (
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <button
          ref={toggle}
          type="button"
          onClick={() => { setError(""); setDraft(saved); }}
          aria-label={saved ? t("Edit note: {requirement}", { requirement: requirement || name }) : label}
          className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-brand-text hover:underline max-sm:min-h-[44px]"
        >
          <NotebookPen className="size-3.5" aria-hidden="true" /> {saved ? t("Edit note") : name}
        </button>
        {saved && <div className="min-w-0 max-w-prose flex-1 whitespace-pre-wrap text-sm text-foreground">{saved}</div>}
      </div>
    );
  }
  return (
    <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="max-w-prose">
      <textarea
        ref={field}
        value={draft}
        rows={3}
        readOnly={busy}
        maxLength={MAX_LENGTH}
        aria-label={label}
        placeholder={requirement ? t("What have you done that the report missed? “I haven't done this” is fine too.") : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          void save();
        }}
        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-faint focus:border-brand focus:outline-none max-sm:text-base"
      />
      {error && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-400">{error}</p>}
      <div className="mt-1.5 flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy || draft.trim() === saved} aria-busy={busy} className="rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-brand-foreground disabled:opacity-50 max-sm:min-h-[44px]">
          {busy ? t("Saving…") : saved && !draft.trim() ? t("Delete note") : t("Save note")}
        </button>
        <button type="button" disabled={busy} onClick={() => setDraft(null)} className="text-xs text-muted hover:text-foreground disabled:opacity-50 max-sm:min-h-[44px]">
          {t("Cancel")}
        </button>
        <span className="text-xs text-faint">{t("Your CV does not change. Run the intake mode to use your notes.")}</span>
      </div>
    </form>
  );
}

/** A CV Match row with its note on the line below. */
export function MatchNoteRow({ children, columns, ...note }: NoteProps & { children: ReactNode; columns: number }) {
  return (
    <>
      <tr>{children}</tr>
      <tr className="print:hidden">
        <td colSpan={columns}>
          {/* The table is wider than a phone and scrolls sideways. Keep the note in view. */}
          <div className="sticky left-3 max-w-prose max-sm:w-[calc(100vw-5rem)]"><MatchNote {...note} /></div>
        </td>
      </tr>
    </>
  );
}
