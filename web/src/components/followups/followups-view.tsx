"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { isSearchOnlyWrite, queryWithLiveSearch } from "@/lib/list-search-sync.mjs";
import { useListSearch } from "@/lib/use-list-search";
import { CalendarClock, ChevronDown, ChevronRight, Loader2, Pin, Search, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { CompanyLogo } from "@/components/company-logo";
import { LogDialog } from "@/components/followups/log-dialog";
import { QuietCompanies } from "@/components/followups/quiet-companies";
import { NextDateDialog } from "@/components/followups/next-date-dialog";
import { FollowupStatusSelect } from "@/components/followups/followup-status-select";
import { scoreTone } from "@/lib/format";
import {
  type CadenceEntry,
  type FollowupLogEntry,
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
import { displayedFollowup } from "@/lib/displayed-followup.mjs";
import { FOLLOWUPS_NETWORK_ERROR, followupsAfterRefreshFailure, followupsAfterServerError } from "@/lib/followups-refresh.mjs";
import { useT } from "@/components/i18n-provider";
import { rich } from "@/lib/i18n/rich";
import { intlLocale, type T } from "@/lib/i18n";

/** relativeDays() from lib/followups, in the viewer's language. */
function relativeDaysLabel(t: T, daysUntil: number): string {
  if (t.locale === "en") return relativeDays(daysUntil);
  if (daysUntil === 0) return t("today");
  if (daysUntil === 1) return t("tomorrow");
  if (daysUntil > 1) return t.n(daysUntil, "in {n} day", "in {n} days");
  return t.n(-daysUntil, "{n} day ago", "{n} days ago");
}

/** oxfordJoin() from lib/followups, in the viewer's language ("A, B ve C"). */
function listJoin(t: T, parts: string[]): string {
  if (t.locale === "en") return oxfordJoin(parts);
  return new Intl.ListFormat(intlLocale(t.locale), { type: "conjunction" }).format(parts);
}

function translateUrgencyTab(t: T, tab: UrgencyTab): string {
  switch (tab) {
    case "ALL":
      return t("ALL");
    case "OVERDUE":
      return t("OVERDUE");
    case "URGENT":
      return t("URGENT");
    case "WAITING":
      return t("WAITING");
    case "COLD":
      return t("COLD");
  }
}

function translateUrgency(t: T, urgency: Urgency): string {
  switch (urgency) {
    case "urgent":
      return t("urgent");
    case "overdue":
      return t("overdue");
    case "waiting":
      return t("waiting");
    case "cold":
      return t("cold");
  }
}

function translateColumn(t: T, key: SortKey): string {
  switch (key) {
    case "company":
      return t("Company");
    case "role":
      return t("Role");
    case "score":
      return t("Score");
    case "status":
      return t("Status");
    case "urgency":
      return t("Urgency");
    case "days":
      return t("Days since app");
    case "next":
      return t("Next follow-up");
    case "count":
      return t("Follow-ups done");
    case "since":
      return t("Days since F/U");
  }
}

function translateChannel(t: T, channel: string): string {
  switch (channel) {
    case "Email":
      return t("Email");
    case "LinkedIn":
      return t("LinkedIn");
    case "Phone":
      return t("Phone");
    case "Other":
      return t("Other");
    default:
      return channel;
  }
}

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

/** A key per row that is its own even when the tracker repeats a number: the
 *  number, company and role, and which one of those rows it is. Built from the
 *  whole list, so a row keeps its key while a search or tab hides the others. */
function rowKeys(rows: CadenceEntry[]): Map<CadenceEntry, string> {
  const seen = new Map<string, number>();
  return new Map(rows.map((e) => {
    const row = `${e.num}-${e.company}-${e.role}`;
    const nth = seen.get(row) ?? 0;
    seen.set(row, nth + 1);
    return [e, `${row}-${nth}`];
  }));
}

type CadenceResponse = {
  available: boolean;
  metadata: CadenceMetadata | null;
  entries: CadenceEntry[];
  upcoming?: CadenceEntry[];
  refreshFailed?: boolean;
  error?: string;
};

export function FollowupsView() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const t = useT();
  const [isPending, startTransition] = useTransition();

  const [data, setData] = useState<CadenceResponse | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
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
  useEffect(refetch, [refetch]);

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
  const entryKeys = useMemo(() => rowKeys(entries), [entries]);
  const upcomingKeys = useMemo(() => rowKeys(upcoming), [upcoming]);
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

  const removeLogged = async (entry: FollowupLogEntry) => {
    setActionError(null);
    try {
      const res = await fetch("/api/followups/log", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ num: entry.num, expectFollowup: displayedFollowup(entry) }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(typeof j.error === "string" ? t("Couldn't remove the follow-up: {error}", { error: j.error }) : t("Couldn't remove the follow-up."));
      }
    } catch {
      setActionError(t("Couldn't remove the follow-up."));
    }
    refetch();
  };

  const toggleExpand = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const subtitle = !data ? (
    <span className="inline-flex items-center gap-1.5">
      <Loader2 className="size-3.5 animate-spin" /> {t("Computing cadence…")}
    </span>
  ) : data.refreshFailed && !meta ? (
    t("Couldn't refresh")
  ) : !data.available || !meta ? (
    data.error ? t("Cadence failed") : t("Cadence unavailable")
  ) : (
    rich(t("{active} active · {urgent} urgent · {overdue} overdue"), {
      active: <span className="tabular-nums">{meta.actionable}</span>,
      urgent: <span className="tabular-nums">{meta.urgent}</span>,
      overdue: <span className="tabular-nums">{meta.overdue}</span>,
    })
  );

  return (
    <div className="mx-auto max-w-none px-6 py-8">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl tracking-tight text-landing">{t("Follow-ups")}</h1>
          <p className="mt-1 text-sm text-muted">{subtitle}</p>
          <p className="mt-2 max-w-3xl text-xs leading-relaxed text-faint">
            {rich(t("Use <b>Log</b> after you actually send an email, LinkedIn message, or call. The count and next date update automatically; status changes recalculate urgency, while <next>Next date</next> lets you pin a custom reminder."), {
              b: (c) => <span className="font-medium text-muted">{c}</span>,
              next: (c) => <span className="font-medium text-muted">{c}</span>,
            })}
          </p>
        </div>
        <div className="relative w-56 max-w-[35vw]">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("Search company or role…")}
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
          <div className="h-10" />
        </div>
      ) : (
        meta && !filtering && <NarrativeCard meta={meta} entries={entries} />
      )}

      {/* urgency filter */}
      <div className="mt-6 flex flex-wrap gap-1 border-b border-border">
        {URGENCY_TABS.map((u) => {
          const count = u === "ALL" ? entries.length : entries.filter((e) => e.urgency.toUpperCase() === u).length;
          return (
            <button
              key={u}
              onClick={() => setParams({ urgency: u === "ALL" ? null : u })}
              className={cn(
                "-mb-px border-b-2 px-3 py-2 text-xs font-medium transition-colors",
                tab === u ? "border-brand text-foreground" : "border-transparent text-muted hover:text-foreground",
              )}
            >
              {translateUrgencyTab(t, u)} <span className="text-faint tabular-nums">{count}</span>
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
          <EmptyPanel title={t("Cadence failed")} body={t("The cadence engine (followup-cadence.mjs) failed: {error}", { error: data.error })} />
        ) : (
          <EmptyPanel title={t("Cadence unavailable")} body={t("The cadence engine (followup-cadence.mjs) was not found — check that the core scripts are present.")} />
        )
      ) : refreshWithoutAList ? null : data && !isPending && filtered.length === 0 ? (
        filtering ? (
          <EmptyPanel title={t("No matches")} body={t("Try a different urgency filter or clear the search.")} />
        ) : (
          <EmptyPanel title={t("Nothing to chase")} body={t("No active applications need a follow-up. Apply to roles (or update statuses) and the cadence starts tracking them.")} />
        )
      ) : (
        <div className="mt-4 overflow-x-auto rounded-2xl border border-border">
          <table className="w-full min-w-[880px] text-sm">
            <thead className="bg-surface/60 text-left text-xs uppercase tracking-wide text-faint">
              <tr>
                <th className="w-8 px-2 py-2.5"><span className="sr-only">{t("Expand")}</span></th>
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
                        {translateColumn(t, c.key)}
                        <span aria-hidden="true" className={cn(!active && "text-faint")}>
                          {active ? (dir === 1 ? "▲" : "▼") : "⇅"}
                        </span>
                      </button>
                    </th>
                  );
                })}
                <th className="sticky right-0 z-10 bg-background px-2.5 py-2.5 font-medium shadow-[-10px_0_12px_-10px_rgb(28_25_23/0.25)]">
                  {t("Actions")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border" aria-busy={!data || isPending}>
              {!data || isPending ? <FollowupsTableRowsSkeleton /> : filtered.map((e) => {
                const key = entryKeys.get(e)!;
                return (
                  <FollowupRow
                    key={key}
                    entry={e}
                    expanded={expanded.has(key)}
                    onToggle={() => toggleExpand(key)}
                    onLog={() => setDialogFor(e)}
                    onPin={() => setPinFor(e)}
                    onStatusSaved={refetch}
                    onRemove={removeLogged}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data?.available && upcoming.length > 0 && (
        <section className="mt-8">
          <h2 className="text-sm font-semibold uppercase tracking-[0.16em] text-muted">{t("Upcoming")}</h2>
          <p className="mt-1 text-xs text-faint">{t("These have a next date and are not due yet.")}</p>
          <ul className="mt-3 divide-y divide-border rounded-2xl border border-border">
            {upcoming.map((entry) => (
              <li key={upcomingKeys.get(entry)} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm">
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
  const t = useT();
  const due = meta.overdue + meta.urgent;
  if (due <= 0) return null;

  const pressing = entries.filter((e) => e.urgency === "overdue" || e.urgency === "urgent").slice(0, 4);

  const parts: string[] = [];
  if (meta.overdue > 0) parts.push(t("Overdue follow-ups: {n}", { n: meta.overdue }));
  if (meta.urgent > 0) parts.push(t("Urgent: {n}", { n: meta.urgent }));
  if (pressing.length > 0) {
    parts.push(t("most pressing today: {list}", { list: listJoin(t, pressing.map((e) => `${e.company} (#${e.num})`)) }));
    const days = pressing.map((e) => e.daysSinceApplication);
    const max = Math.max(...days);
    parts.push(days.every((d) => d === max) ? t("all {n} days since applied", { n: max }) : t("up to {n} days since applied", { n: max }));
  }

  return (
    <div
      className={cn(
        "mt-5 rounded-xl border border-border border-l-4 bg-surface/40 px-4 py-3 text-sm text-muted",
        meta.overdue > 0 ? "border-l-red-500" : "border-l-amber-500",
      )}
    >
      {parts.join(" — ")}
    </div>
  );
}

function FollowupRow({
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
  onToggle: () => void;
  onLog: () => void;
  onPin: () => void;
  onStatusSaved: () => void;
  onRemove: (entry: FollowupLogEntry) => void;
}) {
  const t = useT();
  const statusLabel = e.status.charAt(0).toUpperCase() + e.status.slice(1);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <>
      <tr className="group transition-colors hover:bg-surface/40">
        <td className="px-2 py-3">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-label={expanded ? t("Hide follow-up history for {company}", { company: e.company }) : t("Show follow-up history for {company}", { company: e.company })}
            className="rounded p-1 text-faint transition hover:text-foreground"
          >
            <Chevron className="size-4" />
          </button>
        </td>
        <td className="px-2.5 py-3 font-medium">
          {e.reportPath ? (
            <Link href={`/pipeline/${e.num}`} className="flex items-center gap-2.5 transition-colors group-hover:text-brand-text">
              <CompanyLogo name={e.company} size={20} />
              {e.company}
            </Link>
          ) : (
            <span className="flex items-center gap-2.5">
              <CompanyLogo name={e.company} size={20} />
              {e.company}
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
            title={t("Urgency is calculated from status, follow-up history, and the next follow-up date")}
          >
            {translateUrgency(t, e.urgency)}
          </Badge>
        </td>
        <td className={cn("px-2.5 py-3 tabular-nums", daysHeatClass(e.daysSinceApplication))}>{e.daysSinceApplication}</td>
        <td className="whitespace-nowrap px-2.5 py-3">
          {e.daysUntilNext == null ? (
            <span className="text-faint">—</span>
          ) : (
            <span className={cn(e.daysUntilNext < 0 && "font-medium text-red-700 dark:text-red-400")} title={e.nextFollowupDate ?? undefined}>
              {relativeDaysLabel(t, e.daysUntilNext)}
            </span>
          )}
          {e.nextOverride && (
            <span
              className="ml-1.5 inline-flex align-[-1px]"
              title={t("Pinned to {date} — cleared when you log a follow-up", { date: e.nextOverride })}
              aria-label={t("Pinned manually")}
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
              onClick={onLog}
              aria-label={t("Log follow-up for {company}", { company: e.company })}
              title={t("Log a follow-up (date, channel, contact, notes)")}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted transition-colors hover:bg-brand-soft hover:text-brand-text"
            >
              {t("Log")}
            </button>
            <button
              type="button"
              onClick={onPin}
              aria-label={t("Next date for {company}", { company: e.company })}
              title={e.nextOverride ? t("Next date pinned to {date} — change or clear", { date: e.nextOverride }) : t("Pin a custom next follow-up date")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-brand-soft hover:text-brand-text",
                e.nextOverride ? "text-brand-text" : "text-muted",
              )}
            >
              <CalendarClock className="size-3.5" />
              {t("Next date")}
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
}

function HistoryPanel({ entry: e, onRemove }: { entry: CadenceEntry; onRemove: (entry: FollowupLogEntry) => void }) {
  // Tolerate an older core engine (CAREER_OPS_ROOT can point at a separate
  // checkout whose followup-cadence.mjs predates the per-entry followups[]).
  const history = e.followups ?? [];
  const t = useT();
  return (
    <div className="space-y-2 pl-7 text-sm">
      {history.length === 0 ? (
        <p className="text-faint">{t("No follow-ups logged yet.")}</p>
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
                    onClick={() => onRemove(f)}
                    title={t("Remove this logged follow-up (added by mistake?)")}
                    aria-label={t("Remove follow-up logged {date}", { date: f.date })}
                    className="rounded p-0.5 text-faint opacity-0 transition group-hover/item:opacity-100 hover:text-red-500 focus-visible:opacity-100"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </span>
              <span className="tabular-nums text-muted">{f.date}</span>
              <Badge tone="muted">{translateChannel(t, f.channel)}</Badge>
              {f.contact && <span className="text-muted">{f.contact}</span>}
              {f.notes && <span className="text-faint">{f.notes}</span>}
            </li>
          ))}
        </ul>
      )}
      {e.contacts.length > 0 && (
        <p className="text-xs text-faint">
          {t("Suggested contacts:")}{" "}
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
