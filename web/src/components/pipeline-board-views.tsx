"use client";

import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { Application } from "@/lib/career-ops";
import { Badge } from "@/components/ui/badge";
import { CompanyLogo } from "@/components/company-logo";
import { StatusSelect } from "@/components/status-select";
import { CANONICAL_STATES, scoreTone } from "@/lib/format";
import { applicationKey } from "@/lib/pipeline-status.mjs";
import { cn } from "@/lib/cn";
import { reduceHeldSave } from "@/lib/status-save-hold.mjs";
import { companyPresentation } from "@/lib/company-presentation.mjs";
import { groupApplicationsByStatus, timelineApplications } from "@/lib/pipeline-board.mjs";
import { useT } from "@/components/i18n-provider";
import { translateStatus } from "@/lib/i18n";

type HeldSaveMap = ReturnType<typeof reduceHeldSave>;

type BoardViewProps = {
  apps: Application[];
  detailQuery: string;
  heldSaves: HeldSaveMap;
  onStatusSaved: (r: Application, status: string, restoreFocus: boolean) => void;
  onHeldSave: (
    key: string,
    n: string,
    event: { type: "start"; status: string } | { type: "fail"; error: string } | { type: "clear" },
  ) => void;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, n: string) => void;
  onArm: (event: PointerEvent<HTMLAnchorElement>, n: string) => void;
};

const CLOSED_OPEN_KEY = "career-ops:kanban-closed-open";

/** Whether the Closed column is open, and its toggle. */
export function useClosedColumn(): [boolean, () => void] {
  // Closed is usually the longest column and never the next thing to do, so it
  // starts folded. Opening it lasts for the browser tab.
  const [closedOpen, setClosedOpen] = useState(false);
  useEffect(() => {
    try {
      setClosedOpen(sessionStorage.getItem(CLOSED_OPEN_KEY) === "1");
    } catch {
      // Storage is blocked: Closed starts folded.
    }
  }, []);
  function toggleClosed() {
    setClosedOpen(!closedOpen);
    try {
      sessionStorage.setItem(CLOSED_OPEN_KEY, closedOpen ? "0" : "1");
    } catch {
      // Storage is blocked: the choice lasts until the page is left.
    }
  }
  return [closedOpen, toggleClosed];
}

/** `unfiltered` is the board's rows before the search and the filters. It
 * decides which stages are empty, so typing never folds a column. */
export function PipelineKanbanView({
  apps,
  unfiltered,
  closedOpen,
  onToggleClosed,
  detailQuery,
  heldSaves,
  onStatusSaved,
  onHeldSave,
  onOpen,
  onArm,
}: BoardViewProps & { unfiltered: Application[]; closedOpen: boolean; onToggleClosed: () => void }) {
  const t = useT();
  const columns = groupApplicationsByStatus(apps, CANONICAL_STATES);
  const emptyStages = useMemo(
    () => new Set(groupApplicationsByStatus(unfiltered, CANONICAL_STATES).filter((col) => col.apps.length === 0).map((col) => col.stage)),
    [unfiltered],
  );
  const closedToggle = useRef<HTMLButtonElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const pendingFocusKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const targetKey = pendingFocusKeyRef.current;
    if (!targetKey) return;
    const cards = boardRef.current?.querySelectorAll<HTMLElement>("[data-application-key]");
    if (!cards) return;
    for (const card of cards) {
      if (card.dataset.applicationKey === targetKey) {
        const trigger = card.querySelector<HTMLButtonElement>("[data-status-editor] button");
        if (trigger) {
          pendingFocusKeyRef.current = null;
          requestAnimationFrame(() => trigger.focus());
        }
        return;
      }
    }
    pendingFocusKeyRef.current = null;
    // The card moved into the folded Closed column, so it is not on the page.
    if (apps.some((app) => applicationKey(app) === targetKey)) closedToggle.current?.focus();
  }, [apps]);

  return (
    <div ref={boardRef} className="mt-4 flex gap-4 overflow-x-auto pb-6" aria-label={t("Applications Kanban board")}>
      {columns.map((col) => {
        const name = col.isOther ? t("Other") : col.isClosed ? t("Closed") : translateStatus(t, col.stage);
        const folded = emptyStages.has(col.stage) || (col.isClosed && !closedOpen);
        return (
        <div
          key={col.stage}
          role="group"
          aria-label={name}
          className={cn(
            "flex shrink-0 flex-col rounded-xl border border-border bg-surface/50",
            folded ? "w-11 items-center px-1 py-3" : "w-72 space-y-3 p-3",
          )}
        >
          <div className={cn("flex items-center gap-2", folded ? "flex-col" : "justify-between px-1")}>
            <div className={cn("text-xs font-bold uppercase tracking-wider", folded && "[writing-mode:vertical-rl]", emptyStages.has(col.stage) ? "text-faint" : "text-foreground")}>
              {col.isClosed && !emptyStages.has(col.stage) ? (
                <button
                  ref={closedToggle}
                  type="button"
                  aria-expanded={closedOpen}
                  title={closedOpen ? t("Fold this column") : t("Open this column")}
                  onClick={onToggleClosed}
                  className="inline-flex items-center gap-1 rounded uppercase tracking-wider hover:text-brand-text focus-visible:ring-2 focus-visible:ring-brand/40"
                >
                  {name}
                  <ChevronRight aria-hidden="true" className={cn("size-3.5", closedOpen && "rotate-180")} />
                </button>
              ) : name}
            </div>
            <span className="rounded-full border border-border bg-surface-hover px-2 py-0.5 text-[10px] font-bold text-muted tabular-nums">
              {col.apps.length}
            </span>
          </div>

          {!folded && <div className="max-h-[70vh] flex-1 space-y-2 overflow-y-auto pr-0.5">
            {col.apps.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/60 p-4 text-center text-[11px] text-faint">
                {t("Empty")}
              </div>
            ) : (
              col.apps.map((r) => {
                const company = companyPresentation(r);
                const key = applicationKey(r);
                const detailHref = `/pipeline/${encodeURIComponent(r.n)}${detailQuery ? `?${detailQuery}` : ""}`;
                return (
                  <div
                    key={key}
                    data-application-key={key}
                    className="space-y-2.5 rounded-lg border border-border bg-surface p-3 shadow-sm transition-colors hover:border-brand/40"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        href={detailHref}
                        onPointerDown={(e) => onArm(e, r.n)}
                        onClick={(e) => onOpen(e, r.n)}
                        className="flex min-w-0 items-center gap-2 text-xs font-bold text-foreground hover:text-brand-text"
                      >
                        <CompanyLogo name={company.logoName} size={18} />
                        <span className="truncate">{company.label}</span>
                      </Link>
                      <span className="shrink-0 font-mono text-[10px] text-faint">#{r.n}</span>
                    </div>

                    <div className="text-[11px] text-muted">{r.role}</div>

                    {r.notes && (
                      <div className="line-clamp-2 rounded bg-surface-hover/40 p-1.5 text-[10px] text-faint">
                        {r.notes}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 border-t border-border/40 pt-2">
                      <Badge tone={scoreTone(r.score)}>{r.score || "—"}</Badge>
                      <StatusSelect
                        n={r.n}
                        current={r.status}
                        inline
                        applicationLabel={`${company.label} — ${r.role} (#${r.n})`}
                        heldSave={heldSaves.get(key)}
                        onHeldSave={(event) => onHeldSave(key, r.n, event)}
                        onSaved={(status, restoreFocus) => {
                          if (restoreFocus) {
                            pendingFocusKeyRef.current = key;
                          }
                          onStatusSaved(r, status, restoreFocus);
                        }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>}
        </div>
        );
      })}
    </div>
  );
}

export function PipelineTimelineView({
  apps,
  detailQuery,
  heldSaves,
  onStatusSaved,
  onHeldSave,
  onOpen,
  onArm,
}: BoardViewProps) {
  const t = useT();
  const ordered = timelineApplications(apps);

  return (
    <div className="mt-4 space-y-3" aria-label={t("Applications Timeline")}>
      {ordered.map((r) => {
        const company = companyPresentation(r);
        const key = applicationKey(r);
        const detailHref = `/pipeline/${encodeURIComponent(r.n)}${detailQuery ? `?${detailQuery}` : ""}`;
        return (
          <div
            key={key}
            data-application-key={key}
            className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface p-4 shadow-sm sm:flex-row sm:items-center"
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-xs font-bold text-brand-text tabular-nums">
                #{r.n}
              </div>
              <div className="min-w-0">
                <Link
                  href={detailHref}
                  onPointerDown={(e) => onArm(e, r.n)}
                  onClick={(e) => onOpen(e, r.n)}
                  className="flex items-center gap-2 text-sm font-bold text-foreground hover:text-brand-text"
                >
                  <CompanyLogo name={company.logoName} size={18} />
                  <span className="truncate">{company.label}</span>
                </Link>
                <div className="truncate text-xs text-muted">{r.role}</div>
                <div className="mt-0.5 text-[11px] text-faint">
                  {r.appliedDate
                    ? t("Applied on {date}", { date: r.appliedDate })
                    : t("Evaluated on {date}", { date: r.date || "—" })}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-3">
              <Badge tone={scoreTone(r.score)}>{r.score || "—"}</Badge>
              <StatusSelect
                n={r.n}
                current={r.status}
                inline
                applicationLabel={`${company.label} — ${r.role} (#${r.n})`}
                heldSave={heldSaves.get(key)}
                onHeldSave={(event) => onHeldSave(key, r.n, event)}
                onSaved={(status, restoreFocus) => onStatusSaved(r, status, restoreFocus)}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
