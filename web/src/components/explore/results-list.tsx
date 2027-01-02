"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Plus, ArrowUpDown, ChevronDown, Check, LayoutGrid, List, Loader2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import type { DiscoveredOffer } from "@/lib/explore";
import { CHINA_SOURCES } from "@/lib/employer-preset.mjs";
import {
  DEFAULT_SORT,
  FIT_BANDS,
  applyResultsView,
  availableSortKeys,
  countBands,
  flipSortDir,
  normalizeSort,
  toggleBand,
  toggleSortKey,
  type FitBand,
  type SortDir,
  type SortKey,
  type SortSpec,
} from "@/lib/results-view.mjs";
import { CostBadge } from "@/components/cost/cost-badge";
import { DiscoveryCard } from "./discovery-card";
import { renderExploreMsg, useExplore } from "./explore-provider";
import { useT } from "@/components/i18n-provider";
import { intlLocale, type T } from "@/lib/i18n";

function bandLabel(t: T, band: FitBand): string {
  switch (band) {
    case "strong":
      return t("strong");
    case "related":
      return t("related");
    case "weak":
      return t("weak");
  }
}

function sortKeyLabel(t: T, key: SortKey): string {
  switch (key) {
    case "fresh":
      return t("Fresh");
    case "title":
      return t("Title");
    case "company":
      return t("Company");
    case "fit":
      return t("Fit");
  }
}

function sortDirLabel(t: T, key: SortKey, dir: SortDir): string {
  switch (key) {
    case "fresh":
      return dir === "desc" ? t("Newest first") : t("Oldest first");
    case "title":
    case "company":
      return dir === "asc" ? t("A–Z") : t("Z–A");
    case "fit":
      return dir === "desc" ? t("Strongest first") : t("Weakest first");
  }
}

export type EnrichedOffer = DiscoveredOffer & { inPipeline: boolean; evaluatedN?: string };

type Layout = "grid" | "list";

const segmented = "inline-flex rounded-lg border border-border bg-surface/40 p-0.5 text-xs";
const segmentOn = "bg-brand-soft text-brand-text";
const segmentOff = "text-muted hover:text-foreground";

export function ResultsList({ offers }: { offers: EnrichedOffer[] }) {
  const { companiesScanned, partial, error, addToPipeline, added, skipped, skipNotice, undoSkip, dismissSkipNotice, mode, running } = useExplore();
  const t = useT();
  const isAi = mode === "ai";
  const employer = offers.some(o => CHINA_SOURCES.includes(o.source));
  const [q, setQ] = useState("");
  const [sortSpec, setSortSpec] = useState<SortSpec[]>(() => [...DEFAULT_SORT]);
  const [hiddenBands, setHiddenBands] = useState<ReadonlySet<FitBand>>(() => new Set());
  const [layout, setLayout] = useState<Layout>("grid");
  const [sortOpen, setSortOpen] = useState(false);
  const sortRef = useRef<HTMLDivElement>(null);
  const sortTriggerRef = useRef<HTMLButtonElement>(null);

  // Fit bands are free title-vs-profile estimates on scan offers only; the fit
  // controls stay out of the way when nothing in this result set carries one.
  const bandCounts = useMemo(() => countBands(offers), [offers]);
  const hasFit = FIT_BANDS.some((b) => bandCounts[b] > 0);
  const sortKeys = useMemo(() => availableSortKeys(offers), [offers]);
  // A choice made earlier (e.g. Fit) falls back when a later run has nothing to apply it to.
  const sort = useMemo(() => normalizeSort(sortSpec, sortKeys), [sortSpec, sortKeys]);

  const view = useMemo(() => applyResultsView(offers, { query: q, hiddenBands, sort }), [offers, q, hiddenBands, sort]);
  // A skipped role leaves the list, like a filtered one: the card is gone until
  // "Move to Inbox" brings it back.
  const visible = useMemo(() => view.filter((o) => !skipped.has(o.url)), [view, skipped]);

  // "Add all" acts on what is on screen, so a filter can't bulk-add rows the user can't see.
  const addable = visible.filter((o) => !o.inPipeline && !o.evaluatedN && !added.has(o.url));

  useEffect(() => {
    if (!sortOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!sortRef.current?.contains(e.target as Node)) setSortOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setSortOpen(false);
      // Closing the menu from the keyboard puts focus back on the button that opened it.
      sortTriggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [sortOpen]);

  // The skip notice fades on its own, unless an undo is running, failed, or
  // left a warning to read.
  useEffect(() => {
    if (!skipNotice || skipNotice.busy || skipNotice.error || skipNotice.warning) return;
    const timer = setTimeout(() => dismissSkipNotice(), 8000);
    return () => clearTimeout(timer);
  }, [skipNotice, dismissSkipNotice]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <p className="text-sm text-foreground">
            <span className="font-semibold">{offers.length}</span> {isAi ? t.n(offers.length, "candidate", "candidates") : employer ? t.n(offers.length, "match", "matches") : t.n(offers.length, "fresh role", "fresh roles")}
            {visible.length !== offers.length && <span className="text-faint"> · {t("{n} shown", { n: visible.length })}</span>}
            <CostBadge kind={isAi ? "spend" : "free-network"} size="xs" className="ml-2 align-middle" />
          </p>
          <p className="text-[12px] text-faint">
            {isAi
              ? t("found by AI on the open web · unverified until you evaluate")
              : employer
                ? t("From selected employer sites · check the original JD · 0 tokens spent")
                : `${companiesScanned > 0 ? t("{n} companies scanned", { n: companiesScanned.toLocaleString(intlLocale(t.locale)) }) + " · " : ""}${t("0 tokens spent")}${partial ? " · " + t("some boards were unreachable (normal for public directories)") : ""}`}
          </p>
          {!isAi && error && <p className="text-[12px] text-amber-800 dark:text-amber-300">{renderExploreMsg(t, error)}</p>}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border border-border bg-surface/40 px-2.5 py-1.5">
            <Search className="size-3.5 text-faint" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("Filter results…")}
              className="w-32 bg-transparent text-[13px] outline-none placeholder:text-faint"
            />
          </div>

          {hasFit && (
            <div role="group" aria-label={t("Filter by fit")} className={segmented}>
              {FIT_BANDS.map((b) => {
                const on = !hiddenBands.has(b);
                const band = bandLabel(t, b);
                return (
                  <button
                    key={b}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setHiddenBands((h) => toggleBand(h, b))}
                    title={on ? t("Hide {band}-fit results", { band }) : t("Show {band}-fit results", { band })}
                    className={cn("rounded-md px-2.5 py-1 font-medium capitalize transition-colors", on ? segmentOn : cn(segmentOff, "text-faint line-through"))}
                  >
                    {band} <span className="tabular-nums text-faint">{bandCounts[b]}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div ref={sortRef} className="relative">
            <button
              ref={sortTriggerRef}
              type="button"
              aria-haspopup="true"
              aria-expanded={sortOpen}
              onClick={() => setSortOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface/40 px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-brand-soft hover:text-brand-text"
            >
              <ArrowUpDown className="size-3.5 text-faint" />
              {t("Sort: {summary}", { summary: sort.map((s) => sortKeyLabel(t, s.key)).join(" · ") })}
              <ChevronDown className="size-3.5 text-faint" />
            </button>
            {sortOpen && (
              <div role="group" aria-label={t("Sort by")} className="absolute right-0 top-full z-20 mt-1 w-72 rounded-xl border border-border bg-surface p-1.5 shadow-xl">
                <p className="px-2 pb-2 pt-1 text-[12px] leading-snug text-muted">{t("Pick one or more. The order you pick is the priority. Use the chip to flip direction.")}</p>
                {sortKeys.map((key) => {
                  const idx = sort.findIndex((s) => s.key === key);
                  const on = idx >= 0;
                  const locked = on && sort.length === 1;
                  const keyLabel = sortKeyLabel(t, key);
                  return (
                    <div key={key} className="flex items-center gap-2 px-1 py-0.5">
                      <button
                        type="button"
                        aria-pressed={on}
                        aria-disabled={locked || undefined}
                        title={locked ? t("At least one sort stays on") : undefined}
                        onClick={() => setSortSpec(toggleSortKey(sort, key))}
                        className="flex flex-1 items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left text-[13px] text-foreground transition-colors hover:bg-surface-hover"
                      >
                        <span className={cn("grid size-4 shrink-0 place-items-center rounded border", on ? "border-brand bg-brand text-white" : "border-border")}>
                          {on && <Check className="size-3" strokeWidth={3} />}
                        </span>
                        {keyLabel}
                        {on && <span className="ml-1 text-xs font-semibold tabular-nums text-brand-text">{idx + 1}</span>}
                      </button>
                      {on && (
                        <button
                          type="button"
                          aria-label={t("{label}: {dir}. Flip direction", { label: keyLabel, dir: sortDirLabel(t, key, sort[idx].dir) })}
                          onClick={() => setSortSpec(flipSortDir(sort, key))}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-surface/40 px-2 py-1 text-xs text-foreground transition-colors hover:bg-brand-soft hover:text-brand-text"
                        >
                          {sortDirLabel(t, key, sort[idx].dir)}
                          <ArrowUpDown className="size-3 text-faint" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div role="group" aria-label={t("View")} className={segmented}>
            {(
              [
                { id: "grid", label: t("Grid view"), Icon: LayoutGrid },
                { id: "list", label: t("List view"), Icon: List },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-label={label}
                aria-pressed={layout === id}
                title={label}
                onClick={() => setLayout(id)}
                className={cn("rounded-md px-2 py-1 transition-colors", layout === id ? segmentOn : segmentOff)}
              >
                <Icon className="size-3.5" />
              </button>
            ))}
          </div>

          {addable.length > 1 && (
            <button
              type="button"
              onClick={() => addToPipeline(addable)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface/40 px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-brand-soft hover:text-brand-text"
            >
              <Plus className="size-3.5" /> {t("Add all {n}", { n: addable.length })}
            </button>
          )}
        </div>
      </div>

      {skipNotice && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-surface/60 px-3 py-2 text-xs text-muted">
          <span>{t("Skipped {company} · {title}", { company: skipNotice.company, title: skipNotice.title })}</span>
          {skipNotice.rows.length > 0 && (
            <button
              type="button"
              onClick={() => void undoSkip()}
              disabled={skipNotice.busy}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 font-medium text-foreground transition-colors hover:bg-brand-soft hover:text-brand-text disabled:opacity-60"
            >
              {skipNotice.busy && <Loader2 className="size-3 animate-spin" />}
              {t("Move to Inbox")}
            </button>
          )}
          {skipNotice.error && <span className="text-amber-800 dark:text-amber-300">{skipNotice.error}</span>}
          {skipNotice.warning && <span className="text-amber-800 dark:text-amber-300">{skipNotice.warning}</span>}
          <button
            type="button"
            aria-label={t("Dismiss")}
            onClick={dismissSkipNotice}
            className="ml-auto rounded p-0.5 text-faint transition-colors hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      <div className={layout === "list" ? "flex flex-col gap-2" : "grid gap-3 sm:grid-cols-2 xl:grid-cols-3"}>
        {visible.map((o) => (
          <DiscoveryCard key={o.url} offer={o} inPipeline={o.inPipeline} evaluatedN={o.evaluatedN} layout={layout === "list" ? "row" : "card"} allowSkip={!isAi} />
        ))}
      </div>

      {visible.length === 0 && (q.trim() || hiddenBands.size > 0 || !running) && (
        <p className="py-10 text-center text-sm text-faint">
          {view.length > 0 && view.every((o) => skipped.has(o.url))
            ? t("You skipped every role in these results.")
            : q.trim() || hiddenBands.size === 0
              ? t("No results match “{q}”.", { q })
              : t("No results in the selected fit bands.")}
        </p>
      )}
    </div>
  );
}
