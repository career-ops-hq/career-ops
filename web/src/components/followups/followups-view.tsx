"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { isSearchOnlyWrite, queryWithLiveSearch } from "@/lib/list-search-sync.mjs";
import { useListSearch } from "@/lib/use-list-search";
import { CalendarClock, ChevronDown, ChevronRight, Loader2, Pin, Search, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { LazyCompanyLogo } from "@/components/followups/lazy-company-logo";
import { LogDialog } from "@/components/followups/log-dialog";
import { QuietCompanies, preloadQuietCompanies } from "@/components/followups/quiet-companies";
import { NextDateDialog } from "@/components/followups/next-date-dialog";
import { FollowupStatusSelect } from "@/components/followups/followup-status-select";
import { scoreTone } from "@/lib/format";
import {
  type CadenceEntry,
  type CadenceMetadata,
  type Urgency,
  daysHeatClass,
  oxfordJoin,
  relativeDays,
  urgencyRank,
  urgencyTone,
} from "@/lib/followups";
import { cn } from "@/lib/cn";
import { FollowupsTableRowsSkeleton } from "@/components/page-loading-skeletons";
import { startRouteProgress } from "@/components/route-progress";
import { selectUpcomingFollowups } from "@/lib/core/followup-view.mjs";
import { followupsSummarySlot } from "@/lib/followups-summary-slot.mjs";
import { FOLLOWUPS_NETWORK_ERROR, followupsAfterRefreshFailure, followupsAfterServerError } from "@/lib/followups-refresh.mjs";

// The /followups tracker: WHO needs a nudge today, HOW urgent, WHEN the next
// touch is due, and the permanent history of every follow-up sent. The verdict
// is the core's followup-cadence.mjs (via /api/followups?full=1) — this view
// only filters, sorts, and records.

const URGENCY_TABS = ["ALL", "OVERDUE", "URGENT", "WAITING", "COLD"] as const;
type UrgencyTab = (typeof URGENCY_TABS)[number];

const COLUMNS = [
  { key: "company", label: "Company" },
  { key: "role", label: "Role" },
  { key: "score", label: "Score" },
  { key: "status", label: "Status" },
  { key: "urgency", label: "Urgency" },
  { key: "days", label: "Days since app" },
  { key: "next", label: "Next follow-up" },
  { key: "count", label: "Follow-ups done" },
  { key: "since", label: "Days since F/U" },
] as const;
type SortKey = (typeof COLUMNS)[number]["key"];
// table-layout: fixed with set widths, so the header does not shift when the
// skeleton rows give way to real ones. Company and Role share what is left.
const COL_WIDTHS: Record<SortKey, string | undefined> = {
  company: undefined,
  role: undefined,
  score: "w-18",
  status: "w-34",
  urgency: "w-22",
  days: "w-28",
  next: "w-32",
  count: "w-28",
  since: "w-28",
};
// A long tracker renders its rows in slices so the first paint is not one
// long task: enough rows to fill a tall screen, then ROW_STEP per macrotask.
const FIRST_ROWS = 30;
const ROW_STEP = 30;
const SORT_KEYS = COLUMNS.map((c) => c.key);

/** Sortable value per column; null means "always last, either direction". */
function sortVal(e: CadenceEntry, key: SortKey): string | number | null {
  switch (key) {
    case "company":
      return e.company.toLowerCase();
    case "role":
      return e.role.toLowerCase();
    case "score": {
      const m = e.score?.match(/(\d+(?:\.\d+)?)/);
      return m ? parseFloat(m[1]) : null;
    }
    case "status":
      return e.status;
    case "urgency":
      // Severity, not alphabetical: negate rank so DESCENDING (▼, the first
      // click) puts the most pressing first — matching how the ▼ glyph reads.
      return -urgencyRank(e.urgency);
    case "days":
      return e.daysSinceApplication;
    case "next":
      return e.daysUntilNext;
    case "count":
      return e.followupCount;
    case "since":
      return e.daysSinceLastFollowup;
  }
}

type CadenceResponse = {
  available: boolean;
  metadata: CadenceMetadata | null;
  entries: CadenceEntry[];
  upcoming?: CadenceEntry[];
  refreshFailed?: boolean;
  error?: string;
};

export function FollowupsView({ initial }: { initial?: Record<string, unknown> } = {}) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();

  const [data, setData] = useState<CadenceResponse | null>(initial ? ({ ...(initial as CadenceResponse), refreshFailed: false }) : null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [dialogFor, setDialogFor] = useState<CadenceEntry | null>(null);
  const [pinFor, setPinFor] = useState<CadenceEntry | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refetch = useCallback(() => {
    fetch("/api/followups?full=1")
      .then(async (r) => {
        if (!r.ok) return setData(followupsAfterServerError(await r.json().catch(() => null)));
        const d: CadenceResponse = await r.json();
        setData({ ...d, refreshFailed: false });
      })
      .catch(() => setData((current) => followupsAfterRefreshFailure(current)));
  }, []);
  // Server-read cadence (app/followups/page.tsx) needs no fetch on mount.
  useEffect(() => {
    if (!initial) refetch();
    // Mount only: later refreshes call refetch directly.
  }, []);
  // Start the quiet-companies check now; its panel mounts after this list loads.
  useEffect(preloadQuietCompanies, []);

  // URL is the source of truth for tab/sort/dir (Pipeline convention); search
  // stays local for snappy typing, seeded from the URL. No sort param → the
  // engine's own order (most pressing first) and all headers show ⇅.
  const pTab = (params.get("urgency") ?? "").toUpperCase();
  const tab: UrgencyTab = (URGENCY_TABS as readonly string[]).includes(pTab) ? (pTab as UrgencyTab) : "ALL";
  const pSort = params.get("sort") ?? "";
  const sortKey: SortKey | null = (SORT_KEYS as readonly string[]).includes(pSort) ? (pSort as SortKey) : null;
  const dir = (params.get("dir") === "-1" ? -1 : 1) as 1 | -1;

  const qRef = useRef(params.get("q") ?? "");
  const commitParams = useCallback(
    (updates: Record<string, string | number | null>) => {
      const qs = queryWithLiveSearch(params.toString(), updates, qRef.current);
      if (qs === params.toString()) return false;
      const href = `${pathname}${qs ? `?${qs}` : ""}`;
      // Search already filtered the rows. A transition would hide them.
      if (isSearchOnlyWrite(updates)) {
        router.replace(href, { scroll: false });
        return true;
      }
      startRouteProgress();
      startTransition(() => {
        router.replace(href, { scroll: false });
      });
      return true;
    },
    [params, router, pathname, startTransition],
  );
  const { q, setQ, setParams } = useListSearch(params, commitParams, qRef);

  const entries = useMemo(() => (data?.available ? data.entries : []), [data]);
  const upcoming = useMemo(() => {
    if (!data?.available) return [];
    if (Array.isArray(data.upcoming)) return data.upcoming;
    return selectUpcomingFollowups(data.entries);
  }, [data]);
  const meta = data?.available ? data.metadata : null;

  const filtering = tab !== "ALL" || q.trim().length > 0;
  // A failed refresh with no list yet is not an empty cadence. A retained list
  // still shows "No matches" when the filter hides every row.
  const refreshWithoutAList = Boolean(data?.refreshFailed && !meta && entries.length === 0);
  const filtered = useMemo(() => {
    let rows = entries;
    if (tab !== "ALL") rows = rows.filter((e) => e.urgency.toUpperCase() === tab);
    if (q.trim()) {
      const needle = q.toLowerCase();
      rows = rows.filter((e) => `${e.company} ${e.role}`.toLowerCase().includes(needle));
    }
    if (!sortKey) return rows; // engine order: most pressing first
    return [...rows].sort((a, b) => {
      const av = sortVal(a, sortKey);
      const bv = sortVal(b, sortKey);
      if (av == null && bv == null) return 0;
      if (av == null) return 1; // nulls last, either direction
      if (bv == null) return -1;
      if (typeof av === "string" && typeof bv === "string") return av.localeCompare(bv) * dir;
      return ((av as number) - (bv as number)) * dir;
    });
  }, [entries, tab, q, sortKey, dir]);

  const tabCounts = useMemo(() => {
    const counts: Record<UrgencyTab, number> = { ALL: entries.length, OVERDUE: 0, URGENT: 0, WAITING: 0, COLD: 0 };
    for (const e of entries) {
      const t = e.urgency.toUpperCase() as UrgencyTab;
      if (t in counts && t !== "ALL") counts[t]++;
    }
    return counts;
  }, [entries]);

  const [rowLimit, setRowLimit] = useState(FIRST_ROWS);
  // A new tab, search or sort starts the slices over: switching from a 4-row
  // tab back to ALL otherwise mounted ~300 rows in one long task, and a sort
  // reordered them all at once. The header is not sticky, so whoever clicks a
  // sort is at the top of the table and the rows below refill out of view.
  const sliceKey = `${tab}|${q}|${sortKey}|${dir}`;
  const [slicedFor, setSlicedFor] = useState(sliceKey);
  if (slicedFor !== sliceKey) {
    setSlicedFor(sliceKey);
    setRowLimit(FIRST_ROWS);
  }
  useEffect(() => {
    if (rowLimit >= filtered.length) return;
    const id = window.setTimeout(() => setRowLimit((n) => n + ROW_STEP), 0);
    return () => window.clearTimeout(id);
  }, [rowLimit, filtered.length]);
  const shownRows = useMemo(() => filtered.slice(0, rowLimit), [filtered, rowLimit]);

  const removeLogged = useCallback(async (num: number) => {
    setActionError(null);
    try {
      const res = await fetch("/api/followups/log", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ num }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(typeof j.error === "string" ? `Couldn't remove the follow-up: ${j.error}` : "Couldn't remove the follow-up.");
      }
    } catch {
      setActionError("Couldn't remove the follow-up.");
    }
    refetch();
  }, [refetch]);

  // Stable callbacks + a memoized row: each slice of rows then renders only
  // the new rows, not every row already on screen.
  const toggleExpand = useCallback(
    (num: number) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(num)) next.delete(num);
        else next.add(num);
        return next;
      }),
    [],
  );

  const subtitle = !data ? (
    <span className="inline-flex items-center gap-1.5">
      <Loader2 className="size-3.5 animate-spin" /> Computing cadence…
    </span>
  ) : data.refreshFailed && !meta ? (
    "Couldn't refresh"
  ) : !data.available || !meta ? (
    data.error ? "Cadence failed" : "Cadence unavailable"
  ) : (
    <>
      <span className="tabular-nums">{meta.actionable}</span> active ·{" "}
      <span className="tabular-nums">{meta.urgent}</span> urgent ·{" "}
      <span className="tabular-nums">{meta.overdue}</span> overdue
    </>
  );

  return (
    <div className="mx-auto max-w-none px-6 py-8">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <h1 className="font-display text-2xl tracking-tight text-landing">Follow-ups</h1>
          <p className="mt-1 text-sm text-muted">{subtitle}</p>
          <p className="mt-2 max-w-3xl text-xs leading-relaxed text-faint">
            Use <span className="font-medium text-muted">Log</span> after you actually send an email, LinkedIn message, or call. The count and next date update automatically; status changes recalculate urgency, while <span className="font-medium text-muted">Next date</span> lets you pin a custom reminder.
          </p>
        </div>
        <div className="relative w-full shrink-0 sm:max-w-xs lg:w-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search company or role…"
            className="w-full rounded-md border border-border bg-surface/60 py-2 pl-9 pr-3 text-sm outline-none transition-colors placeholder:text-faint focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand/40"
          />
        </div>
      </div>

      {followupsSummarySlot({
        pending: !data,
        filtering,
        hasSummary: Boolean(meta),
        due: (meta?.overdue ?? 0) + (meta?.urgent ?? 0),
      }) === "reserved" ? (
        <div className="mt-5 rounded-xl border border-transparent px-4 py-3 text-sm leading-5" aria-hidden="true">
          <div className="h-15 xl:h-10" />
        </div>
      ) : (
        meta && !filtering && <NarrativeCard meta={meta} entries={entries} />
      )}

      {/* urgency filter */}
      <div className="mt-6 flex flex-wrap gap-1 border-b border-border">
        {URGENCY_TABS.map((t) => {
          const count = tabCounts[t];
          return (
            <button
              key={t}
              onClick={() => setParams({ urgency: t === "ALL" ? null : t })}
              className={cn(
                "-mb-px border-b-2 px-3 py-2 text-xs font-medium transition-colors",
                tab === t ? "border-brand text-foreground" : "border-transparent text-muted hover:text-foreground",
              )}
            >
              {t} <span className="text-faint tabular-nums">{count}</span>
            </button>
          );
        })}
      </div>

      {actionError && <p className="mt-3 text-xs text-red-500">{actionError}</p>}
      {data?.refreshFailed && (
        <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{FOLLOWUPS_NETWORK_ERROR}</p>
      )}

      {data && !data.available && !data.refreshFailed ? (
        data.error ? (
          <EmptyPanel title="Cadence failed" body={`The cadence engine (followup-cadence.mjs) failed: ${data.error}`} />
        ) : (
          <EmptyPanel title="Cadence unavailable" body="The cadence engine (followup-cadence.mjs) was not found — check that the core scripts are present." />
        )
      ) : refreshWithoutAList ? null : data && !isPending && filtered.length === 0 ? (
        filtering ? (
          <EmptyPanel title="No matches" body="Try a different urgency filter or clear the search." />
        ) : (
          <EmptyPanel title="Nothing to chase" body="No active applications need a follow-up. Apply to roles (or update statuses) and the cadence starts tracking them." />
        )
      ) : (
        <div className="mt-4 overflow-x-auto rounded-2xl border border-border">
          <table className="w-full min-w-[1240px] table-fixed text-sm">
            <colgroup>
              <col className="w-9" />
              {COLUMNS.map((c) => (
                <col key={c.key} className={COL_WIDTHS[c.key]} />
              ))}
              <col className="w-37" />
            </colgroup>
            <thead className="bg-surface/60 text-left align-bottom text-xs uppercase tracking-wide text-faint">
              <tr>
                <th className="px-2 py-2.5"><span className="sr-only">Expand</span></th>
                {COLUMNS.map((c) => {
                  const active = sortKey === c.key;
                  return (
                    <th key={c.key} aria-sort={active ? (dir === 1 ? "ascending" : "descending") : "none"} className="px-2.5 py-2.5 font-medium">
                      <button
                        type="button"
                        className="inline-flex cursor-pointer select-none items-center gap-1 uppercase tracking-wide hover:text-foreground"
                        onClick={() =>
                          // First click on Urgency descends (most pressing first —
                          // how ▼ reads); other columns start ascending.
                          setParams({ sort: c.key, dir: active ? dir * -1 : c.key === "urgency" ? -1 : 1 })
                        }
                      >
                        {c.label}
                        <span aria-hidden="true" className={cn(!active && "text-faint")}>
                          {active ? (dir === 1 ? "▲" : "▼") : "⇅"}
                        </span>
                      </button>
                    </th>
                  );
                })}
                <th className="sticky right-0 z-10 bg-[color-mix(in_srgb,var(--surface)_60%,var(--bg))] px-2.5 py-2.5 font-medium shadow-[-10px_0_12px_-10px_rgb(28_25_23/0.25)]">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border" aria-busy={!data || isPending}>
              {!data || isPending ? <FollowupsTableRowsSkeleton /> : shownRows.map((e) => (
                <FollowupRow
                  key={e.num}
                  entry={e}
                  expanded={expanded.has(e.num)}
                  onToggle={toggleExpand}
                  onLog={setDialogFor}
                  onPin={setPinFor}
                  onStatusSaved={refetch}
                  onRemove={removeLogged}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data?.available && upcoming.length > 0 && (
        <section className="mt-8">
          <h2 className="text-sm font-semibold uppercase tracking-[0.16em] text-muted">Upcoming</h2>
          <p className="mt-1 text-xs text-faint">These have a next date and are not due yet.</p>
          <ul className="mt-3 divide-y divide-border rounded-2xl border border-border">
            {upcoming.map((entry) => (
              <li key={entry.num} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm">
                <Link href={`/pipeline/${entry.num}`} className="font-medium text-foreground hover:text-brand-text">
                  {entry.company}
                  {entry.role ? <span className="font-normal text-muted"> · {entry.role}</span> : null}
                </Link>
                <span className="tabular-nums text-faint">{entry.nextFollowupDate}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Below the due list: a follow-up you can still send outranks a company
          that has already stopped replying. */}
      {data && <QuietCompanies />}

      {dialogFor && <LogDialog entry={dialogFor} onClose={() => setDialogFor(null)} onLogged={refetch} />}
      {pinFor && <NextDateDialog entry={pinFor} onClose={() => setPinFor(null)} onChanged={refetch} />}
    </div>
  );
}

/** The one-sentence "what to do first" card — only when something is due and no
 *  filter narrows the view (spec: hidden while any filter/search is active). */
function NarrativeCard({ meta, entries }: { meta: CadenceMetadata; entries: CadenceEntry[] }) {
  const due = meta.overdue + meta.urgent;
  if (due <= 0) return null;

  const pressing = entries.filter((e) => e.urgency === "overdue" || e.urgency === "urgent").slice(0, 4);

  const parts: string[] = [];
  if (meta.overdue > 0) parts.push(`Overdue follow-ups: ${meta.overdue}`);
  if (meta.urgent > 0) parts.push(`Urgent: ${meta.urgent}`);
  if (pressing.length > 0) {
    parts.push(`most pressing today: ${oxfordJoin(pressing.map((e) => `${e.company} (#${e.num})`))}`);
    const days = pressing.map((e) => e.daysSinceApplication);
    const max = Math.max(...days);
    parts.push(days.every((d) => d === max) ? `all ${max} days since applied` : `up to ${max} days since applied`);
  }

  return (
    <div
      className={cn(
        "mt-5 rounded-xl border border-border border-l-4 bg-surface/40 px-4 py-3 text-sm text-muted",
        meta.overdue > 0 ? "border-l-red-500" : "border-l-amber-500",
      )}
      title={parts.join(" — ")}
    >
      {/* Same height as the reserved slot while loading, so the tabs and the
          table below do not move when the sentence arrives. */}
      <p className="min-h-15 leading-5 xl:min-h-10">{parts.join(" — ")}</p>
    </div>
  );
}

const FollowupRow = memo(function FollowupRow({
  entry: e,
  expanded,
  onToggle,
  onLog,
  onPin,
  onStatusSaved,
  onRemove,
}: {
  entry: CadenceEntry;
  expanded: boolean;
  onToggle: (num: number) => void;
  onLog: (entry: CadenceEntry) => void;
  onPin: (entry: CadenceEntry) => void;
  onStatusSaved: () => void;
  onRemove: (num: number) => void;
}) {
  const statusLabel = e.status.charAt(0).toUpperCase() + e.status.slice(1);
  const router = useRouter();
  const prefetch = useCallback(() => router.prefetch(`/pipeline/${e.num}`), [router, e.num]);
  // Hover waits a beat: a wheel scroll slides every row under a resting
  // pointer, and each pointerenter would otherwise prefetch that row.
  const hoverTimer = useRef<number | null>(null);
  const onHover = useCallback(() => {
    hoverTimer.current ??= window.setTimeout(prefetch, 120);
  }, [prefetch]);
  const onLeave = useCallback(() => {
    if (hoverTimer.current != null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <>
      {/* No color transition on the row or its company link: a wheel scroll
          moves :hover across a row per frame, and each one started two
          transitions (restyle + repaint every frame on a slow CPU).
          `relative` makes each row its own paint layer. Without it, every
          ~1200px of scroll moved the page's cull rect and Chrome re-recorded
          ~150 rows in one frame (Paint ≈20ms on a 4x-throttled phone, the only
          frames over 32ms); as layers, rows already painted reuse their cached
          display items and only the rows entering the cull rect are painted. */}
      <tr className="group relative hover:bg-surface/40">
        <td className="px-2 py-3">
          <button
            type="button"
            onClick={() => onToggle(e.num)}
            aria-expanded={expanded}
            aria-label={`${expanded ? "Hide" : "Show"} follow-up history for ${e.company}`}
            className="rounded p-1 text-faint transition hover:text-foreground"
          >
            <Chevron className="size-4" />
          </button>
        </td>
        {/* The company column shares what the fixed columns leave of the
            table (wider on phones, which scroll it anyway); a long name
            truncates instead of running into Role. */}
        <td className="px-2.5 py-3 font-medium" title={e.company}>
          {e.reportPath ? (
            // Viewport prefetch fetched a /pipeline/N route for every row a
            // scroll passed (138 requests in one flick of a 324-row list), and
            // parsing them landed on the scroll frames. Prefetch on intent.
            <Link
              href={`/pipeline/${e.num}`}
              prefetch={false}
              onPointerEnter={onHover}
              onPointerLeave={onLeave}
              onTouchStart={prefetch}
              onFocus={prefetch}
              className="flex min-w-0 items-center gap-2.5 group-hover:text-brand-text"
            >
              <LazyCompanyLogo name={e.company} size={20} />
              <span className="truncate">{e.company}</span>
            </Link>
          ) : (
            <span className="flex min-w-0 items-center gap-2.5">
              <LazyCompanyLogo name={e.company} size={20} />
              <span className="truncate">{e.company}</span>
            </span>
          )}
        </td>
        <td className="max-w-56 truncate px-2.5 py-3 text-muted">{e.role}</td>
        <td className="px-2.5 py-3">
          <Badge tone={scoreTone(e.score)}>{e.score || "—"}</Badge>
        </td>
        <td className="px-2.5 py-3">
          <FollowupStatusSelect n={e.num} current={statusLabel} onSaved={onStatusSaved} />
        </td>
        <td className="px-2.5 py-3">
          <Badge
            tone={urgencyTone(e.urgency)}
            title="Urgency is calculated from status, follow-up history, and the next follow-up date"
          >
            {e.urgency}
          </Badge>
        </td>
        <td className={cn("px-2.5 py-3 tabular-nums", daysHeatClass(e.daysSinceApplication))}>{e.daysSinceApplication}</td>
        <td className="whitespace-nowrap px-2.5 py-3">
          {e.daysUntilNext == null ? (
            <span className="text-faint">—</span>
          ) : (
            <span className={cn(e.daysUntilNext < 0 && "font-medium text-red-700 dark:text-red-400")} title={e.nextFollowupDate ?? undefined}>
              {relativeDays(e.daysUntilNext)}
            </span>
          )}
          {e.nextOverride && (
            <span
              className="ml-1.5 inline-flex align-[-1px]"
              title={`Pinned to ${e.nextOverride} — cleared when you log a follow-up`}
              aria-label="Pinned manually"
            >
              <Pin className="size-3 text-brand-text" />
            </span>
          )}
        </td>
        <td className="px-2.5 py-3 tabular-nums">{e.followupCount}</td>
        <td className={cn("px-2.5 py-3 tabular-nums", daysHeatClass(e.daysSinceLastFollowup))}>
          {e.daysSinceLastFollowup == null ? <span className="text-faint">—</span> : e.daysSinceLastFollowup}
        </td>
        <td className="sticky right-0 z-10 whitespace-nowrap bg-background px-2.5 py-3 shadow-[-10px_0_12px_-10px_rgb(28_25_23/0.25)]">
          <span className="inline-flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => onLog(e)}
              aria-label={`Log follow-up for ${e.company}`}
              title="Log a follow-up (date, channel, contact, notes)"
              className="rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-brand-soft hover:text-brand-text"
            >
              Log
            </button>
            <button
              type="button"
              onClick={() => onPin(e)}
              aria-label={`Next date for ${e.company}`}
              title={e.nextOverride ? `Next date pinned to ${e.nextOverride} — change or clear` : "Pin a custom next follow-up date"}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-brand-soft hover:text-brand-text",
                e.nextOverride ? "text-brand-text" : "text-muted",
              )}
            >
              <CalendarClock className="size-3.5" />
              Next date
            </button>
          </span>
        </td>
      </tr>
      {expanded && (
        <tr className="bg-surface/30">
          <td colSpan={COLUMNS.length + 2} className="px-4 py-3">
            <HistoryPanel entry={e} onRemove={onRemove} />
          </td>
        </tr>
      )}
    </>
  );
});


function HistoryPanel({ entry: e, onRemove }: { entry: CadenceEntry; onRemove: (num: number) => void }) {
  // Tolerate an older core engine (CAREER_OPS_ROOT can point at a separate
  // checkout whose followup-cadence.mjs predates the per-entry followups[]).
  const history = e.followups ?? [];
  return (
    <div className="space-y-2 pl-7 text-sm">
      {history.length === 0 ? (
        <p className="text-faint">No follow-ups logged yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {history.map((f, i) => (
            <li key={`${f.num ?? "b"}-${f.date}-${i}`} className="group/item flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              {/* Fixed-width leading slot keeps every entry's text aligned,
                  whether or not it is deletable (legacy bullets carry no num). */}
              <span className="inline-flex w-5 shrink-0 justify-center self-center">
                {f.num != null && (
                  <button
                    type="button"
                    onClick={() => onRemove(f.num!)}
                    title="Remove this logged follow-up (added by mistake?)"
                    aria-label={`Remove follow-up logged ${f.date}`}
                    className="rounded p-0.5 text-faint opacity-0 transition group-hover/item:opacity-100 hover:text-red-500 focus-visible:opacity-100"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </span>
              <span className="tabular-nums text-muted">{f.date}</span>
              <Badge tone="muted">{f.channel}</Badge>
              {f.contact && <span className="text-muted">{f.contact}</span>}
              {f.notes && <span className="text-faint">{f.notes}</span>}
            </li>
          ))}
        </ul>
      )}
      {e.contacts.length > 0 && (
        <p className="text-xs text-faint">
          Suggested contacts:{" "}
          {e.contacts.map((c, i) => (
            <span key={c.email}>
              {i > 0 && ", "}
              <a href={`mailto:${c.email}`} className="text-muted underline decoration-dotted underline-offset-2 transition-colors hover:text-brand-text">
                {c.name ? `${c.name} <${c.email}>` : c.email}
              </a>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function EmptyPanel({ title, body }: { title: string; body: string }) {
  return (
    <div className="mt-4 rounded-2xl border border-dashed border-border bg-surface/30 px-6 py-12 text-center">
      <p className="font-display text-lg">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted">{body}</p>
    </div>
  );
}
