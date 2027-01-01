"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { REFERENCE_TABS, referenceTabForKey } from "@/lib/cv-studio/reference.mjs";
import { CvPreview } from "./cv-preview";

type Tab = "preview" | "jd" | "report";

const LABELS: Record<Tab, string> = { preview: "Preview", jd: "Job description", report: "Report" };

/**
 * What the CV is checked against while it is edited (#7409): the live preview
 * (the default, as before), the archived job description, or the evaluation
 * report. Every panel stays mounted, so switching never reloads anything or
 * touches the editor's state. The preview is moved out of sight instead of
 * hidden, so it keeps laying out each edit and its page estimate stays current
 * next to the tabs while another source is read.
 */
export function ReferencePanel({ html, jd, report, pages, onPages }: { html: string; jd: ReactNode; report: ReactNode; pages: number | null; onPages: (pages: number) => void }) {
  const [tab, setTab] = useState<Tab>("preview");
  const id = useId();
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  function onKey(e: KeyboardEvent<HTMLButtonElement>) {
    const next = referenceTabForKey(tab, e.key) as Tab | null;
    if (!next) return;
    e.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  const panel = (t: Tab) => ({ role: "tabpanel" as const, id: `${id}-panel-${t}`, "aria-labelledby": `${id}-tab-${t}` });
  const readable = "max-h-[calc(100dvh-9rem)] overflow-auto rounded-2xl border border-border bg-surface/40 px-4 py-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand sm:px-5 max-lg:max-h-none";

  return (
    <section aria-label="Reference" className="relative">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Reference source" className="inline-flex rounded-full border border-border bg-surface/70 p-0.5">
          {(REFERENCE_TABS as Tab[]).map((t) => (
            <button
              key={t}
              ref={(el) => {
                tabRefs.current[t] = el;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${t}`}
              aria-selected={tab === t}
              aria-controls={`${id}-panel-${t}`}
              tabIndex={tab === t ? 0 : -1}
              onClick={() => setTab(t)}
              onKeyDown={onKey}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand max-sm:min-h-[36px]",
                tab === t ? "bg-brand text-brand-foreground" : "text-muted hover:text-foreground",
              )}
            >
              {LABELS[t]}
            </button>
          ))}
        </div>
        {/* The preview's own estimate, shown here while the preview is not. */}
        {tab !== "preview" && pages !== null && <PageEstimate pages={pages} testId="studio-page-estimate" />}
      </div>

      <div
        {...panel("preview")}
        inert={tab !== "preview"}
        aria-hidden={tab !== "preview" || undefined}
        className={cn(tab !== "preview" && "pointer-events-none absolute inset-x-0 top-0 h-0 overflow-hidden")}
      >
        <CvPreview html={html} onPages={onPages} />
      </div>
      <div {...panel("jd")} hidden={tab !== "jd"} tabIndex={0} className={readable}>
        {jd}
      </div>
      <div {...panel("report")} hidden={tab !== "report"} tabIndex={0} className={readable}>
        {report}
      </div>
    </section>
  );
}

/** The preview's own page estimate, for where the preview itself is out of sight. */
export function PageEstimate({ pages, testId }: { pages: number; testId: string }) {
  return (
    <span data-testid={testId} className="text-xs tabular-nums text-muted">
      {pages} page{pages === 1 ? "" : "s"} (estimate)
    </span>
  );
}
