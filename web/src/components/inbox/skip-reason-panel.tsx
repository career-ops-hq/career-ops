"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/i18n-provider";
import { cn } from "@/lib/cn";

export type SkipPick = { id: string; label: string };
export type SkipAnswer = { text: string; picks: string[] };

const MAX_LENGTH = 500;

/** Opens under a row: why skip it? Enter skips, with or without a reason. Esc cancels. */
export function SkipReasonPanel({ company, picks, onSkip, onCancel }: {
  company: string;
  picks: SkipPick[];
  onSkip: (answer: SkipAnswer | null) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current ??= document.activeElement;
    input.current?.focus();
  }, []);
  const cancel = () => {
    onCancel();
    if (opener.current instanceof HTMLElement) opener.current.focus();
  };
  const empty = !text.trim() && chosen.length === 0;
  const label = t("Why skip {company}?", { company });

  return (
    // A dialog, so the inbox keys leave everything in it alone.
    <div
      role="dialog"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        cancel();
      }}
      className="basis-full rounded-xl border border-brand/30 bg-brand-soft/50 p-3"
    >
      <form onSubmit={(event) => { event.preventDefault(); onSkip(empty ? null : { text: text.trim(), picks: chosen }); }}>
        <label className="block text-sm font-medium text-foreground">
          {label}
          <input
            ref={input}
            type="text"
            value={text}
            maxLength={MAX_LENGTH}
            onChange={(event) => setText(event.target.value)}
            placeholder={t("In your own words (optional)")}
            className="mt-1.5 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm font-normal text-foreground placeholder:text-faint focus:border-brand focus:outline-none max-sm:min-h-[44px] max-sm:text-base"
          />
        </label>
        {picks.length > 0 && (
          <div role="group" aria-label={t("Common reasons")} className="mt-2 flex flex-wrap gap-1.5">
            {picks.map((pick) => {
              const on = chosen.includes(pick.id);
              return (
                <button
                  key={pick.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setChosen((ids) => on ? ids.filter((id) => id !== pick.id) : [...ids, pick.id])}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-xs transition-colors max-sm:min-h-[44px]",
                    on ? "border-brand bg-brand text-brand-foreground" : "border-border bg-surface text-muted hover:border-brand/40 hover:text-foreground",
                  )}
                >
                  {t(pick.label)}
                </button>
              );
            })}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
          <button type="button" onClick={cancel} className="text-xs text-muted hover:text-foreground max-sm:min-h-[44px]">
            {t("Cancel")}
          </button>
          <button type="submit" className="rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-brand-foreground max-sm:min-h-[44px]">
            {empty ? t("Skip without reason") : t("Skip and save reason")}
          </button>
        </div>
      </form>
    </div>
  );
}
