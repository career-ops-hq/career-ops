"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, Coins, Settings, Sparkles, X } from "lucide-react";
import { CompanyLogo } from "@/components/company-logo";
import { CostBadge } from "@/components/cost/cost-badge";
import { cn } from "@/lib/cn";
import { formatRunCostEstimate } from "@/lib/run-cost-estimate.mjs";
import { EvaluationOptions } from "@/components/evaluation-options";
import { useT } from "@/components/i18n-provider";
import { inboxName } from "@/lib/inbox-name.mjs";

export type ShortItem = { url: string; company: string; role: string };

// The persistent shortlist tray — bottom-sheet on mobile (thumb-zone), floating card
// on desktop. "Score shortlist" is the ONLY token spend in the whole inbox: cost is
// shown BEFORE the click and gated behind an explicit confirm (never spend by surprise).
export function ShortlistTray({
  items,
  scoreCount,
  reviewCount,
  sections,
  onSectionsChange,
  estimate,
  hasCli,
  onRemove,
  onClear,
  onScore,
}: {
  items: ShortItem[];
  scoreCount: number;
  reviewCount: number;
  sections: string[];
  onSectionsChange: (next: string[]) => void;
  estimate: { tokens?: number; usd?: number };
  hasCli: boolean;
  onRemove: (url: string) => void;
  onClear: () => void;
  onScore: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  if (items.length === 0) return null;

  const canScore = scoreCount > 0;
  const costText = formatRunCostEstimate(estimate, t("No estimate for this selection yet"));

  return (
    <div className="fixed inset-x-0 bottom-0 z-30 sm:bottom-4">
      <div className="mx-auto max-w-3xl sm:px-6">
        <div className="border-t border-border bg-surface shadow-lg shadow-black/10 sm:rounded-2xl sm:border">
          {canScore && confirming && (
            <div className="max-h-[55vh] overflow-y-auto border-b border-border px-3 py-3 sm:px-4">
              <EvaluationOptions sections={sections} onChange={onSectionsChange} />
            </div>
          )}
          {/* expandable saved-items list */}
          {open && (
            <ul className="max-h-64 divide-y divide-border overflow-y-auto px-3 py-1">
              {items.map((it) => {
                const name = inboxName(it);
                return (
                <li key={it.url} className="flex items-center gap-2.5 py-2">
                  <CompanyLogo name={it.company} size={18} />
                  <span className="min-w-0 flex-1 truncate text-sm">
                    <span className="font-medium">{name.company}</span>{name.role ? <> <span className="text-muted">· {name.role}</span></> : null}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemove(it.url)}
                    aria-label={t("Remove {company}", { company: name.company })}
                    className="inline-flex items-center justify-center rounded-md p-1 text-faint transition-colors hover:text-foreground max-sm:min-h-[44px] max-sm:min-w-[44px]"
                  >
                    <X className="size-4" />
                  </button>
                </li>
                );
              })}
            </ul>
          )}

          {/* the persistent bar */}
          <div className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-sm font-medium max-sm:min-h-[44px]"
            >
              <ChevronDown className={cn("size-4 text-muted transition-transform", open && "rotate-180")} />
              {t("Shortlist")} <span className="tabular-nums text-brand-text">({items.length})</span>
            </button>

            {open && (
              <button type="button" onClick={onClear} className="text-xs text-faint transition-colors hover:text-foreground max-sm:min-h-[44px]">
                {t("Clear")}
              </button>
            )}

            <div className="ml-auto flex items-center gap-2">
              {canScore && (!confirming ? (
                <button
                  type="button"
                  onClick={() => setConfirming(true)}
                  className="inline-flex items-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200 max-sm:min-h-[44px]"
                >
                  <Sparkles className="size-4" />
                  <span>{t("Score {n}", { n: scoreCount })}</span>
                  <span className="hidden text-xs font-normal text-brand-foreground/80 sm:inline">· {costText}</span>
                </button>
              ) : (
                <ConfirmScore n={scoreCount} costText={costText} hasCli={hasCli} onCancel={() => setConfirming(false)} onConfirm={() => { setConfirming(false); onScore(); }} />
              ))}
            </div>
          </div>
          {reviewCount > 0 && (
            <p role="status" className="px-3 pb-2 text-xs text-muted sm:px-4">
              {reviewCount} {reviewCount === 1 ? "posting needs" : "postings need"} review. Open the stopped evaluations from the inbox.
            </p>
          )}
          {!canScore && reviewCount === 0 && (
            <p className="px-3 pb-2 text-xs text-muted sm:px-4">No shortlist postings are ready to score.</p>
          )}

          {/* cost line — always visible on mobile (where it doesn't fit in the button) */}
          {canScore && <div className="flex items-center gap-2 border-t border-border/60 px-3 py-1.5 text-[11px] text-muted sm:hidden">
            <CostBadge kind="spend" size="xs" />
            <span>{t("{cost} — the only step that spends", { cost: costText })}</span>
          </div>}
        </div>
      </div>
    </div>
  );
}

function ConfirmScore({
  n,
  costText,
  hasCli,
  onCancel,
  onConfirm,
}: {
  n: number;
  costText: string;
  hasCli: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  if (!hasCli) {
    return (
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted">{t("No AI configured.")}</span>
        <Link href="/config" className="inline-flex items-center gap-1 rounded-full border border-brand/40 bg-brand-soft px-3 py-1.5 font-medium text-brand-text max-sm:min-h-[44px]">
          <Settings className="size-3.5" /> {t("Set up")}
        </Link>
        <button type="button" onClick={onCancel} className="text-faint hover:text-foreground max-sm:min-h-[44px]">
          {t("Cancel")}
        </button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span className="hidden items-center gap-1 text-[11px] text-muted sm:inline-flex">
        <Coins className="size-3.5 text-brand-text" /> {costText}
      </span>
      <button
        type="button"
        onClick={onConfirm}
        className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-200 max-sm:min-h-[44px]"
      >
        {t("Score {n} now", { n })}
      </button>
      <button type="button" onClick={onCancel} className="rounded-full px-2 py-2 text-xs text-faint transition-colors hover:text-foreground max-sm:min-h-[44px]">
        {t("Cancel")}
      </button>
    </div>
  );
}
