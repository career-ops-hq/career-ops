"use client";

import { memo, startTransition, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useOptimistic, useRef, useState, useTransition, type MouseEvent, type PointerEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search, ChevronsUpDown, X, Compass, ArrowRight, ExternalLink, Download, FileText, Table, Kanban, Calendar, Archive, ArchiveRestore } from "lucide-react";
import type { Application, AwaitingAge, InboxJob, TriageProfile } from "@/lib/career-ops";
import { Badge } from "@/components/ui/badge";
import { CompanyLogo } from "@/components/company-logo";
import { CANONICAL_STATES, scoreNum, scoreTone } from "@/lib/format";
import { StatusSelect } from "@/components/status-select";
import { applicationKey, applySavedStatus, saveStatuses } from "@/lib/pipeline-status.mjs";
import { InboxTriage } from "@/components/inbox/inbox-triage";
import { PipelineAddUrl } from "@/components/pipeline-add-url";
import { cn } from "@/lib/cn";
import { companyPresentation, companySearchText } from "@/lib/company-presentation.mjs";
import { PipelineTableRowsSkeleton } from "@/components/page-loading-skeletons";
import { startRouteProgress } from "@/components/route-progress";
import { sortRows } from "@/lib/core/pipeline-sort.mjs";
import { isReposted, resolveSort } from "@/lib/pipeline-sort.mjs";
import { PageFrame } from "@/components/page-frame";
import { isHiddenRow, listedRows, tabHidesRows } from "@/lib/pipeline-freshness.mjs";
import { activeRows, applyArchiveChange, archivedRows, archivedTabRows, ARCHIVE_MAX_KEYS, inBatches } from "@/lib/pipeline-archive-view.mjs";
import { PIPELINE_TABS, pipelineQuery, pipelineTab, pipelineTabCounts, rowOnPipelineTab, tabStripScrollLeft, trackerDetailHref } from "@/lib/pipeline-navigation.mjs";
import { isSearchOnlyWrite, queryWithLiveSearch } from "@/lib/list-search-sync.mjs";
import { useListSearch } from "@/lib/use-list-search";
import { COMPARE_MAX } from "@/lib/pipeline-compare.mjs";
import { postingHref, postingLabel } from "@/lib/posting-url.mjs";
import { trackerCsv, trackerCsvFilename } from "@/lib/tracker-csv.mjs";
import { clampTrackerWindow, initialTrackerWindow, TRACKER_OVERSCAN, TRACKER_ROW_PX, trackerWindow } from "@/lib/tracker-window.mjs";
import { blockedStatusRows, clearHeldSaves, excludeInFlightStatusRows, offscreenStatusFailures, reduceHeldSave, refusedStatusRows } from "@/lib/status-save-hold.mjs";
import type { RunningStatusSave } from "@/lib/status-save-hold.mjs";
import { moveCursor, OWN_KEYS_SELECTOR, typingFromTarget } from "@/lib/inbox-keys.mjs";
import { rangeKeys, selectionAfterFailedSave, trackerCommand, trackerCursorIndex } from "@/lib/tracker-keys.mjs";
import { appliedPromptStale, appliedSelectionToken, appliedWriteAllowed } from "@/lib/applied-confirm.mjs";
import { SCORE_FLOORS, keepsPendingNames, keepsStoredNames, normalizeView, omissionAfterAttempt, parseViews, removeView, savedViewPayload, upsertView, viewUpdates, viewsForMutation } from "@/lib/pipeline-views.mjs";
import { trackerEmptyPresentation, trackerEmptyState, type TrackerEmptyState } from "@/lib/tracker-empty-state.mjs";
import { trackerEmptyMessage } from "@/lib/tracker-empty.mjs";
import { listEntrySync } from "@/lib/history-back.mjs";
import { pipelineFindRolesHref } from "@/lib/scan-on-load.mjs";
import { useT } from "@/components/i18n-provider";
import { translateStatus } from "@/lib/i18n";
import { rich } from "@/lib/i18n/rich";
import { useJobs } from "@/components/jobs/job-store";
import { browserEvaluations, countsWithBrowser, scoringFact } from "@/lib/pipeline-health.mjs";
import { PipelineHealthLine, type HealthFact } from "@/components/pipeline-health-line";
import type { InboxScoreState } from "@/lib/pipeline-health-server";
import { emptyStageTabs, scoreCell, scoreLegendSentence, tabMeaning, NO_SCORE_KEY, NO_SCORE_TITLE } from "@/lib/pipeline-legend.mjs";
import { COMMUTE_LIMITS, commuteFilterFromParams, commuteLabel, commutePasses, type CommuteCell } from "@/lib/pipeline-commute.mjs";
import { SHIFT_FILTERS, shiftFilterFromParams, shiftFilterOn, shiftPasses } from "@/lib/pipeline-shift.mjs";
import { shiftLabel, shiftValueLabel, type ShiftFields } from "@/lib/shift.mjs";
import { PipelineKanbanView, PipelineTimelineView } from "@/components/pipeline-board-views";

type Tab = (typeof PIPELINE_TABS)[number];
type SavedView = NonNullable<ReturnType<typeof normalizeView>>;

const SORT_KEYS = ["tracker", "company", "role", "score", "status", "date", "applied", "posted", "reposted", "changed"] as const;
// The column headers sort on every key but the status-change date, which only the sort menu offers.
const HEADER_SORT_KEYS = SORT_KEYS.filter((key) => key !== "changed");
const VIEWS_KEY = "career-ops:pipeline-views";
type SortKey = (typeof SORT_KEYS)[number];
type TranslateFn = ReturnType<typeof useT>;

// Two date columns need names that say which date. The keys stay as they are,
// since saved views and URLs carry them.
function sortColumnLabel(t: TranslateFn, key: SortKey): string {
  switch (key) {
    case "tracker":
      return t("tracker");
    case "company":
      return t("company");
    case "role":
      return t("role");
    case "score":
      return t("score");
    case "status":
      return t("status");
    case "date":
      return t("evaluated");
    case "applied":
      return t("applied");
    case "posted":
      return t("posted");
    case "reposted":
      return t("reposted");
    case "changed":
      return t("last status change");
  }
}

// The column headers sort on a wide screen. Below that the date column is
// hidden and on a phone most headers are, so the same sorts are a menu.
const PHONE_SORTS = [
  { value: "score:-1", label: "Score, best first" },
  { value: "score:1", label: "Score, lowest first" },
  { value: "date:-1", label: "Evaluated (newest)" },
  { value: "date:1", label: "Evaluated (oldest)" },
  { value: "applied:-1", label: "Applied (newest)" },
  { value: "applied:1", label: "Applied (oldest)" },
  { value: "posted:-1", label: "Posted (newest)" },
  { value: "posted:1", label: "Posted (oldest)" },
  { value: "reposted:-1", label: "Reposted (most recent)" },
  { value: "reposted:1", label: "Reposted (oldest)" },
  { value: "changed:-1", label: "Last status change (newest)" },
  { value: "changed:1", label: "Last status change (oldest)" },
  { value: "company:1", label: "Company, A to Z" },
  { value: "role:1", label: "Role, A to Z" },
  { value: "tracker:-1", label: "Number, highest first" },
  { value: "status:1", label: "Status" },
] as const;

const NO_HIDDEN_ROWS: Record<string, string> = {};
const NO_SHIFTS: Record<string, ShiftFields> = {};
// Clearing the shift filter, and the filter while no report records a shift: a
// value left in the URL then cannot hide rows behind a filter nobody can see.
const NO_SHIFT_FILTER = { shift: null, weekend: null, employment: null } as const;
// The filter with no limit: every row passes. Used when the plugin is absent,
// so a commute limit left in the URL cannot hide rows nobody can see a time for.
const NO_COMMUTE_FILTER = { max: null, remote: true, unknown: true } as const;

export function PipelineView({
  applications,
  inbox,
  inboxCount,
  inboxFitError = null,
  trackerShape = "rows",
  cvRows = [],
  inboxAges = {},
  hiddenRows = NO_HIDDEN_ROWS,
  commute = null,
  commuteError = null,
  shifts = NO_SHIFTS,
  triage,
  health = [],
  scoreStates = {},
  scoringHealth,
  archivedKeys = [],
  archiveError = null,
}: {
  applications: Application[];
  inbox: InboxJob[] | null;
  inboxCount: number;
  inboxFitError?: string | null;
  trackerShape?: "missing" | "empty" | "malformed" | "rows";
  /** Tracker row numbers that have a tailored CV PDF on disk. */
  cvRows?: string[];
  /** Found, posted, and open facts per pending inbox URL. */
  inboxAges?: Record<string, AwaitingAge>;
  /** Tracker rows whose posting is closed, by row number. Listed only on the Discarded and Skip tabs, or with `?closed=1`. */
  hiddenRows?: Record<string, string>;
  /** Drive time per tracker row number from the commute plugin's data/commute.tsv; a row
   *  with no entry is unknown. null when the plugin wrote no file: no column, no filter. */
  commute?: Record<string, CommuteCell> | null;
  /** Why data/commute.tsv could not be used, shown above the table. */
  commuteError?: string | null;
  /** The shift a row's report records, by row number; a row whose report has no shift fields has no entry. */
  shifts?: Record<string, ShiftFields>;
  /** The candidate's own triage config (config/profile.yml) for the inbox's warnings. */
  triage?: TriageProfile;
  /** Scan, portal and scoring state, already worded. */
  health?: HealthFact[];
  /** Scorer state per pending inbox URL. A URL with no entry is not scored yet. */
  scoreStates?: Record<string, InboxScoreState>;
  /** The counts behind the scoring fact, so the browser's own evaluations can be applied to it. */
  scoringHealth?: { counts: Record<string, number>; batchError: boolean; runnerError: boolean };
  /** applicationKey() of rows archived in data/pipeline-archive.json. */
  archivedKeys?: string[];
  /** Why data/pipeline-archive.json could not be read; archive actions are refused until it is fixed. */
  archiveError?: string | null;
}) {
  const { jobs } = useJobs();
  // A row's browser evaluation is not in the batch ledger the server counted.
  // Only the Inbox tab has the pending URLs, so only it is adjusted.
  const healthFacts = useMemo(() => {
    if (!scoringHealth || !inbox) return health;
    const counts = countsWithBrowser(scoringHealth.counts, scoreStates, [...new Set(inbox.map((job) => job.url))], browserEvaluations(jobs));
    return health.map((fact) => (fact.key === "scoring" ? scoringFact({ ...scoringHealth, scoring: { counts } }) as HealthFact : fact));
  }, [health, scoringHealth, scoreStates, inbox, jobs]);
  const hasCv = useMemo(() => new Set(cvRows), [cvRows]);
  // Optimistic over the server list: an archive click hides the row at once,
  // and the refreshed snapshot takes over once the transition settles.
  const [archived, showArchived] = useOptimistic(
    archivedKeys,
    (current: string[], change: { keys: string[]; archived: boolean }) => applyArchiveChange(current, change),
  );
  const archivedSet = useMemo(() => new Set(archived), [archived]);
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const t = useT();
  const [isPending, startNavigation] = useTransition();
  const [pendingTab, setPendingTab] = useState<Tab | null>(null);
  const [displayMode, setDisplayMode] = useState<"table" | "kanban" | "timeline">("table");
  // Starts AFTER the POST succeeds. React replays the confirmed save over
  // intervening snapshots and discards it when the refresh transition settles.
  const [visibleApplications, showSavedStatus] = useOptimistic(applications, applySavedStatus<Application>);
  const [announcement, setAnnouncement] = useState("");
  // Status saves outlive the virtual row. Pending keeps the chosen status if
  // the row remounts mid-request. Failed is shown on the row, or above the
  // table when that row is off screen.
  const [heldSaves, setHeldSaves] = useState<ReturnType<typeof reduceHeldSave>>(() => new Map());
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState("");
  const [appliedAsk, setAppliedAsk] = useState<Application[] | null>(null);
  const appliedAskYesRef = useRef<HTMLButtonElement>(null);
  const appliedAskScope = useRef<{ selection: string; cursor: number; cursorKey: string } | null>(null);
  const [cursorAnchor, setCursorAnchor] = useState({ key: "", index: -1 });
  const [showEmptyTabs, setShowEmptyTabs] = useState(false);
  const [views, setViews] = useState<SavedView[]>([]);
  const [naming, setNaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [viewError, setViewError] = useState("");
  const [removalWarning, setRemovalWarning] = useState("");
  const storageRejected = useRef(false);
  const omittedWhileRejected = useRef(new Set<string>());
  const pendingWhileRejected = useRef(new Set<string>());
  const activeTab = useRef<HTMLButtonElement>(null);
  const anchor = useRef<string | null>(null);
  const runningSave = useRef<RunningStatusSave | null>(null);

  // The URL is the SINGLE source of truth for tab/min/sort/dir, so the home stat
  // tiles' deep links AND the assistant's filterPipeline/navigate actions drive
  // the table identically (no useState mirror → no desync).
  const tab: Tab = pipelineTab(params.get("tab"));
  const visibleTab = isPending && pendingTab ? pendingTab : tab;
  const pMin = parseFloat(params.get("min") ?? "");
  const minFilter: number | null = Number.isFinite(pMin) ? pMin : null;
  const resolvedSort = resolveSort(params.get("sort"), params.get("dir"), SORT_KEYS, visibleTab);
  const sortKey = resolvedSort.key as SortKey;
  const sortDir = resolvedSort.dir;
  const sort = { key: sortKey, dir: sortDir };
  const commuteOn = commute != null;
  const { max: maxCommute, remote: commuteRemote, unknown: commuteUnknown } = commuteOn ? commuteFilterFromParams(params) : NO_COMMUTE_FILTER;
  const shiftOn = useMemo(() => Object.keys(shifts).length > 0, [shifts]);
  const shiftFilter = useMemo(() => (shiftOn ? shiftFilterFromParams(params) : NO_SHIFT_FILTER), [shiftOn, params]);
  const shiftFiltered = shiftFilterOn(shiftFilter);
  const shiftKey = SHIFT_FILTERS.map(({ param }) => shiftFilter[param] ?? "").join(",");

  // Search filters locally. The URL catches up once typing pauses, so a
  // reload or the browser Back button still has it. Tab changes include the
  // typed value immediately, before that pause.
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
      if (Object.prototype.hasOwnProperty.call(updates, "tab")) {
        const nextTab = String(updates.tab ?? "INBOX").toUpperCase();
        if ((PIPELINE_TABS as readonly string[]).includes(nextTab)) setPendingTab(nextTab as Tab);
      }
      startRouteProgress();
      startNavigation(() => {
        router.replace(href, { scroll: false });
      });
      return true;
    },
    [params, router, pathname, startNavigation],
  );
  const { q, setQ, setParams, cancelPendingSearch } = useListSearch(params, commitParams, qRef);
  // Typing stays local until the URL catches up, so include it when leaving.
  const liveListQuery = pipelineQuery(params.toString(), q);
  // The list entry has to carry that search too. Otherwise Back compares the
  // return link with an older URL and opens a fresh list at the top.
  function syncTypedSearch(event: MouseEvent<HTMLAnchorElement>) {
    // A modified click leaves Pipeline open and opens the link elsewhere.
    // replaceState would show the typed search while Next still has the old
    // params, so the next sort deletes it. The other tab already has the href.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1) return;
    // The search timer would router.replace this list and can steal the click
    // if the list is still mounted while the next page loads.
    cancelPendingSearch();
    const next = listEntrySync(pathname, params.toString(), q);
    if (!next) return;
    const state = window.history.state;
    if (!state || state.__NA !== true) return;
    window.history.replaceState(state, "", next);
  }

  useEffect(() => {
    if (!isPending) setPendingTab(null);
  }, [isPending]);

  useLayoutEffect(() => {
    const strip = activeTab.current?.parentElement;
    if (!strip) return;
    // The tab value does not change when the window narrows, so the strip
    // measures itself again when its width changes.
    const place = () => {
      const button = activeTab.current;
      if (!button || button.parentElement !== strip) return;
      const left = tabStripScrollLeft(strip.getBoundingClientRect(), button.getBoundingClientRect(), strip.scrollLeft);
      if (left !== strip.scrollLeft) strip.scrollLeft = left;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [tab]);

  useEffect(() => {
    try {
      setViews(parseViews(localStorage.getItem(VIEWS_KEY) || "[]"));
    } catch {
      setViews([]);
    }
  }, []);

  function writeSavedViews(action: "save" | "remove", next: SavedView[]) {
    const payload = savedViewPayload(action, next);
    if (payload == null) return false;
    try {
      localStorage.setItem(VIEWS_KEY, payload);
      storageRejected.current = false;
      omittedWhileRejected.current.clear();
      pendingWhileRejected.current.clear();
      setViewError("");
      setRemovalWarning("");
      return true;
    } catch {
      storageRejected.current = true;
      if (action === "remove") setRemovalWarning(t("This removal is not saved yet. Reloading brings the view back."));
      else setViewError(t("This view stays on this page only."));
      return false;
    }
  }

  function mutationBase(extraOmitted: string[] = []) {
    const omitted = [...omittedWhileRejected.current, ...extraOmitted];
    const pending = [...pendingWhileRejected.current];
    try {
      const stored = parseViews(localStorage.getItem(VIEWS_KEY) || "[]");
      return { stored, base: viewsForMutation(views, stored, storageRejected.current, omitted, pending) };
    } catch {
      // Disk could not be read, so keep the in-memory list rather than dropping unchanged views.
      return { stored: [] as SavedView[], base: viewsForMutation(views, [], true, omitted) };
    }
  }

  function saveCurrentView(name: string) {
    const view = normalizeView({ name, tab, q, min: minFilter, sort: sort.key, dir: sort.dir });
    if (!view) {
      setViewError(t("Name the view first."));
      return;
    }
    const { stored, base } = mutationBase();
    const next = upsertView(base, view);
    const added = base.some((item) => item.name === view.name) || next.length > base.length;
    const allow = [...omittedWhileRejected.current];
    const pending = [...pendingWhileRejected.current];
    if (!added || !keepsStoredNames(next, stored, allow) || !keepsPendingNames(next, pending, allow)) {
      setViewError(t("Remove a view first."));
      return;
    }
    omittedWhileRejected.current = new Set(omissionAfterAttempt(allow, view.name, true));
    setViews(next);
    setNaming(false);
    setDraftName("");
    setViewError("");
    if (!writeSavedViews("save", next)) pendingWhileRejected.current.add(view.name);
  }

  function removeSavedView(name: string) {
    const allow = [...omittedWhileRejected.current, name];
    const pending = [...pendingWhileRejected.current];
    const { stored, base } = mutationBase([name]);
    const next = removeView(base, name);
    if (!keepsStoredNames(next, stored, allow) || !keepsPendingNames(next, pending, allow)) {
      // One removal may not free room for every pending view. Remember it
      // and wait for a later write that can keep those views.
      omittedWhileRejected.current.add(name);
      pendingWhileRejected.current.delete(name);
      setViews((current) => current.filter((view) => view.name !== name));
      setRemovalWarning(t("This removal is not saved yet. Reloading brings the view back."));
      return;
    }
    setViews(next);
    if (!writeSavedViews("remove", next)) {
      omittedWhileRejected.current.add(name);
      pendingWhileRejected.current.delete(name);
    }
  }

  function applySaved(view: SavedView) {
    setQ(view.q);
    setParams(viewUpdates(view));
  }

  // The table filters on a deferred copy of the search text. The input shows
  // each keystroke at once; re-filtering and re-rendering every tracker row
  // runs at low priority, and React drops a stale render when the next
  // keystroke arrives, so typing no longer waits on the whole table.
  const deferredQ = useDeferredValue(q);
  // The rendered link keeps the deferred search, so a keystroke does not
  // re-render every row. A click reads the box as it is now. The list URL is
  // written after commit, so a render React abandons cannot change it.
  const detailQuery = pipelineQuery(params.toString(), deferredQ);
  const paramsText = params.toString();
  const paramsRef = useRef(paramsText);
  const routerRef = useRef(router);
  // followDetail stays the same function across keystrokes so a memoized row
  // can skip the render. The ref still sees the latest list-entry write.
  const syncSearchRef = useRef(syncTypedSearch);
  useLayoutEffect(() => {
    paramsRef.current = paramsText;
    routerRef.current = router;
    syncSearchRef.current = syncTypedSearch;
  }, [paramsText, router, syncTypedSearch]);
  const followDetail = useCallback((event: MouseEvent<HTMLAnchorElement>, n: string) => {
    const href = trackerDetailHref(n, paramsRef.current, qRef.current);
    event.currentTarget.href = href;
    syncSearchRef.current(event);
    const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1;
    if (modified) return;
    event.preventDefault();
    routerRef.current.push(href);
  }, []);
  const stampDetail = useCallback((event: PointerEvent<HTMLAnchorElement>, n: string) => {
    event.currentTarget.href = trackerDetailHref(n, paramsRef.current, qRef.current);
  }, []);
  const onStatusSaved = useCallback(
    (r: Application, status: string, restoreFocus: boolean) => {
      const key = applicationKey(r);
      const focusedRow = document.activeElement?.closest("tr");
      if (tab !== "ALL" && tab !== "ARCHIVED" && !rowOnPipelineTab(status, tab) && (restoreFocus || focusedRow?.dataset.applicationKey === key)) {
        activeTab.current?.focus();
      }
      setAnnouncement(t("Application #{n} status saved as {status}.", { n: r.n, status: translateStatus(t, status) }));
      startTransition(() => {
        showSavedStatus({ key, status });
        router.refresh();
      });
    },
    [tab, router, showSavedStatus, t],
  );
  const onHeldSave = useCallback((
    key: string,
    n: string,
    event: { type: "start"; status: string } | { type: "fail" | "refuse"; error: string } | { type: "clear" },
  ) => {
    // A clear event has no application number. Adding one
    // makes the object fail the event union.
    const update = event.type === "clear"
      ? { type: "clear" as const, key }
      : { ...event, key, n };
    setHeldSaves((prev) => reduceHeldSave(prev, update));
  }, []);

  const query = deferredQ.trim();
  // Per-row keys the filter and the sort need, built once per row-list change.
  // Derived inside the filter and the sort comparator instead, every keystroke
  // rebuilt and lowercased a search string for every row TWICE (`filtered` and
  // `matchesInAll`) and re-parsed a score cell on each comparison the sort made.
  // On a tracker of a few thousand rows that measured 21.2 ms per keystroke
  // against 8.2 ms once per row-list change.
  //
  // Keyed by row identity, so a row React has just replaced optimistically
  // simply misses and falls back to deriving its own — never a stale key.
  const rowKeys = useMemo(() => {
    const haystack = new Map<Application, string>();
    const label = new Map<Application, string>();
    for (const r of visibleApplications) {
      haystack.set(r, companySearchText(r).toLowerCase());
      label.set(r, companyPresentation(r).label);
    }
    return { haystack, label };
  }, [visibleApplications]);
  const searchTextOf = useCallback(
    (r: Application) => rowKeys.haystack.get(r) ?? companySearchText(r).toLowerCase(),
    [rowKeys],
  );
  const companyLabelOf = useCallback(
    (r: Application) => rowKeys.label.get(r) ?? companyPresentation(r).label,
    [rowKeys],
  );
  // Score cells repeat heavily across a tracker ("4.2/5" and friends), so one
  // cache by cell text serves both the min-score filter and the sort.
  const scoreOf = useMemo(() => {
    const cache = new Map<string, number>();
    return (s: string) => {
      const cell = s ?? "";
      let value = cache.get(cell);
      if (value === undefined) {
        value = scoreNum(cell);
        cache.set(cell, value);
      }
      return value;
    };
  }, []);
  // Tab counts depend on the row list alone, never on the query or the sort.
  const showHidden = params.get("closed") === "1";
  const tabCounts = useMemo(() => pipelineTabCounts(visibleApplications), [visibleApplications]);
  const archivedCount = useMemo(
    () => archivedTabRows(visibleApplications, archivedSet, hiddenRows, showHidden).length,
    [visibleApplications, archivedSet, hiddenRows, showHidden],
  );
  const hiddenCounts = useMemo(
    () => pipelineTabCounts(visibleApplications.filter((r) => isHiddenRow(r, hiddenRows))),
    [visibleApplications, hiddenRows],
  );
  const tabCountOf = useMemo(() => {
    const counts: Record<string, number> = { INBOX: inboxCount, ALL: listedRows(activeRows(visibleApplications, archivedSet), hiddenRows, "ALL", showHidden).length };
    for (const [t, n] of tabCounts) counts[t] = showHidden || !tabHidesRows(t) ? n : n - (hiddenCounts.get(t) ?? 0);
    return counts;
  }, [inboxCount, visibleApplications, archivedSet, tabCounts, hiddenCounts, hiddenRows, showHidden]);
  const emptyTabs = useMemo(() => emptyStageTabs(tabCountOf, visibleTab), [tabCountOf, visibleTab]);
  const needle = query.toLowerCase();
  const matchesFilters = useCallback(
    (r: Application) => {
      if (minFilter != null) {
        const n = scoreOf(r.score);
        if (Number.isNaN(n) || n < minFilter) return false;
      }
      if (maxCommute != null && !commutePasses(commute?.[r.n], { max: maxCommute, remote: commuteRemote, unknown: commuteUnknown })) return false;
      if (!shiftPasses(shifts[r.n], shiftFilter)) return false;
      return !needle || searchTextOf(r).includes(needle);
    },
    [minFilter, needle, scoreOf, searchTextOf, commute, maxCommute, commuteRemote, commuteUnknown, shifts, shiftFilter],
  );

  const onTab = useMemo(() => {
    if (tab === "INBOX") return [];
    if (tab === "ALL") return activeRows(visibleApplications, archivedSet);
    if (tab === "ARCHIVED") return archivedRows(visibleApplications, archivedSet);
    return visibleApplications.filter((r) => rowOnPipelineTab(r.status, tab));
  }, [visibleApplications, tab, archivedSet]);
  const tabRows = useMemo(() => listedRows(onTab, hiddenRows, tab, showHidden), [onTab, hiddenRows, tab, showHidden]);
  const hiddenOnTab = tabHidesRows(tab) ? onTab.length - listedRows(onTab, hiddenRows, tab, false).length : 0;

  const filtered = useMemo(
    () =>
      // scoreNum is the real score parser (it handles the tracker's "4.2/5"
      // cells); sortRows takes it rather than keeping a second copy (#4333).
      sortRows(
        tabRows.filter(matchesFilters),
        { key: sortKey, dir: sortDir },
        scoreOf,
        companyLabelOf,
      ) as Application[],
    [tabRows, matchesFilters, sortKey, sortDir, scoreOf, companyLabelOf],
  );

  const filteredKeys = useMemo(() => filtered.map(applicationKey), [filtered]);
  const cursor = trackerCursorIndex(filteredKeys, cursorAnchor);
  const cursorKey = filteredKeys[cursor] ?? "";

  const filtering = query !== "" || minFilter != null || maxCommute != null || shiftFiltered;
  const tabLabel = tab === "ALL" ? null : tab.charAt(0) + tab.slice(1).toLowerCase();
  // The empty state needs the All-tab match count. Memoize it with the same
  // inputs as the table filter so a keystroke, while the deferred query is
  // unchanged, does not scan the tracker again.
  const matchesInAll = useMemo(
    () => listedRows(activeRows(visibleApplications, archivedSet), hiddenRows, "ALL", showHidden).filter(matchesFilters).length,
    [visibleApplications, hiddenRows, showHidden, matchesFilters, archivedSet],
  );
  const hiddenMatches = useMemo(
    () => (showHidden ? 0 : listedRows(activeRows(visibleApplications, archivedSet), hiddenRows, "ALL", true).filter(matchesFilters).length - matchesInAll),
    [visibleApplications, hiddenRows, showHidden, matchesFilters, matchesInAll, archivedSet],
  );
  const emptyState =
    filtered.length > 0
      ? null
      : trackerEmptyState({ tabLabel, query, minScore: minFilter, matchesInAll, hiddenMatches, maxCommute, shiftFiltered });
  const searchInput = useRef<HTMLInputElement>(null);

  function clearSearch() {
    setQ("");
    searchInput.current?.focus();
  }

  function clearCommute() {
    setParams({ commute: null, noremote: null, nounknown: null });
  }

  function clearShift() {
    setParams(NO_SHIFT_FILTER);
  }

  const empty =
    emptyState &&
    emptyStateView(emptyState, {
      tabLabel,
      query,
      minFilter,
      maxCommute,
      shiftFiltered,
      showAll: () => setParams({ tab: "ALL" }),
      showHidden: () => setParams({ tab: "ALL", closed: "1" }),
      clearSearch,
      clearMin: () => setParams({ min: null }),
      clearCommute,
      clearShift,
    });
  const filterStatus = isPending || !filtering
    ? ""
    : empty
      ? empty.heading
      : t("{shown} of {total} shown", { shown: filtered.length, total: tabRows.length });

  const filterKey = `${visibleTab}|${deferredQ}|${sort.key}|${sort.dir}|${minFilter ?? ""}|${maxCommute ?? ""}|${commuteRemote}|${commuteUnknown}|${shiftKey}|${filtered.length}`;
  const [windowState, setWindowState] = useState<{ key: string; span: { start: number; end: number } } | null>(null);
  // Until the next measurement after a filter change, keep the last measured
  // rows (fitted to the new count) so a row on screen keeps its editor state.
  // The first-screen guess is only for the paint before any measurement.
  const span = !windowState
    ? initialTrackerWindow(filtered.length)
    : windowState.key === filterKey
      ? windowState.span
      : clampTrackerWindow(windowState.span, filtered.length);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  // TRACKER_ROW_PX is the first-paint guess. Spacers copy one mounted row
  // so the window stays aligned with the scroll position. A confirmation,
  // an error, or a save in flight is taller and does not set that height.
  const [rowPx, setRowPx] = useState(TRACKER_ROW_PX);
  const mountedRows = filtered.slice(span.start, span.end);
  const offscreenFailures = offscreenStatusFailures(heldSaves, mountedRows.map((row) => applicationKey(row)));
  // The checkbox, the sortable columns, the commute column when the plugin is there, and the resume column.
  const columnCount = HEADER_SORT_KEYS.length + 2 + (commuteOn ? 1 : 0);
  // Same test as the selection bar's selectedRows.length > 0.
  const hasSelection = filtered.some((r) => selected.has(applicationKey(r)));

  // A failed save for a row that is off screen, the bulk-save error and the
  // selection bar all render above the table and move it. Remeasure then.
  // Scroll and resize do not fire for those changes.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      if (el.hidden) return;
      const rect = el.getBoundingClientRect();
      // A failed save adds a line. A save in flight can wrap the status
      // controls. Spacers stand in for a normal row, so neither sets the
      // shared height.
      let rowHeight = rowPx;
      for (const row of el.querySelectorAll("tr[data-application-key]")) {
        if (row.querySelector("[role='alert'], [aria-busy='true'], [data-status-confirm]")) continue;
        rowHeight = row.getBoundingClientRect().height || rowPx;
        break;
      }
      if (rowHeight !== rowPx) setRowPx(rowHeight);
      const next = trackerWindow({
        count: filtered.length,
        rowHeight,
        overscan: TRACKER_OVERSCAN,
        tableTop: rect.top,
        viewportHeight: window.innerHeight,
      });
      setWindowState((prev) => {
        if (prev?.key === filterKey && prev.span.start === next.start && prev.span.end === next.end) return prev;
        return { key: filterKey, span: next };
      });
    };
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    // Back restores the list's scroll position after this commit, and that
    // move does not always emit a scroll event. Keep measuring until it lands.
    let frames = 0;
    let raf = 0;
    const followScrollRestore = () => {
      measure();
      frames += 1;
      if (frames < 30) raf = requestAnimationFrame(followScrollRestore);
    };
    raf = requestAnimationFrame(followScrollRestore);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [filterKey, filtered.length, rowPx, heldSaves, bulkError, hasSelection, displayMode]);

  const selectedRows = filtered.filter((r) => selected.has(applicationKey(r)));
  const allSelected = filteredKeys.length > 0 && filteredKeys.every((k) => selected.has(k));

  // Same function every render, so a checkbox tick repaints one row.
  // The ref holds the filtered keys for a Shift-click range.
  const filteredKeysRef = useRef(filteredKeys);
  useLayoutEffect(() => {
    filteredKeysRef.current = filteredKeys;
  });
  const toggleRow = useCallback((key: string, shift: boolean) => {
    // Read the anchor now. The updater runs later, after it moves to this row.
    const from = anchor.current;
    anchor.current = key;
    const keys = filteredKeysRef.current;
    setSelected((prev) => {
      if (shift && from) {
        const range = rangeKeys(keys, from, key);
        if (range) {
          const next = new Set(prev);
          for (const item of range) next.add(item);
          return next;
        }
      }
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  function downloadCsv() {
    const url = URL.createObjectURL(new Blob([trackerCsv(filtered)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = trackerCsvFilename(tab, new Date());
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // A key refused during the save is still not saved, so its line stays.
  function showSaveError(running: RunningStatusSave, error: string) {
    setBulkError(running.note ? `${error} ${running.note}` : error);
  }

  async function commitStatus(rows: Application[], status: string) {
    if (!status || rows.length === 0 || runningSave.current) return;
    const { write, inFlight } = excludeInFlightStatusRows(rows, heldSaves, applicationKey);
    const running: RunningStatusSave = { status, keys: new Set(write.map((row) => applicationKey(row))), refusedKeys: new Set(), note: "" };
    runningSave.current = running;
    setBulkBusy(true);
    setBulkError("");
    // Nothing to save for a row that has the status already, so settle it now.
    const settledKeys = write.filter((row) => row.status === status).map((row) => applicationKey(row));
    setHeldSaves((prev) => clearHeldSaves(prev, settledKeys));
    try {
      const { saved, failed } = await saveStatuses(write, status);
      const notSaved = [
        ...failed,
        ...inFlight.map((row) => ({ n: row.n, error: t("a status save is already in progress") })),
      ];
      const failedNums = new Set(notSaved.map((f) => f.n));
      const savedNums = new Set(saved);
      setSelected((current) => new Set(selectionAfterFailedSave([...current], rows, failedNums, applicationKey)));
      if (notSaved.length > 0) {
        const failure = t("{count} not saved: {details}", {
          count: notSaved.length,
          details: notSaved.map((f) => `#${f.n} (${f.error})`).join(", "),
        });
        showSaveError(running, failure);
      }
      if (saved.length > 0 || failed.length > 0) {
        setAnnouncement(t.n(saved.length, "{n} application set to {status}.", "{n} applications set to {status}.", { status: translateStatus(t, status) }));
      }
      // A row saved here no longer has an older failure to show. A key refused
      // during this save is newer, so its message stays.
      const savedKeys = write.filter((row) => savedNums.has(row.n)).map((row) => applicationKey(row)).filter((key) => !running.refusedKeys.has(key));
      setHeldSaves((prev) => clearHeldSaves(prev, savedKeys));
      startTransition(() => {
        for (const row of write) {
          if (savedNums.has(row.n)) showSavedStatus({ key: applicationKey(row), status });
        }
        router.refresh();
      });
    } finally {
      runningSave.current = null;
      setBulkBusy(false);
    }
  }

  // The key is not kept for later: checked rows stay checked until their save
  // ends, so it could change rows nobody meant.
  function refuseStatus(rows: Application[], status: string, running: RunningStatusSave) {
    const { write, inFlight } = excludeInFlightStatusRows(rows, heldSaves, applicationKey);
    const blocked = blockedStatusRows(inFlight, status, heldSaves, applicationKey);
    const refused = refusedStatusRows(write, status, running, applicationKey);
    const error = t("Another save was still running, so {status} was not saved for {rows}. Set it again there.", {
      status: translateStatus(t, status),
      rows: refused.map((row) => `#${row.n}`).join(", "),
    });
    if (rows.length === 1 && refused.length === 1) {
      const key = applicationKey(refused[0]);
      running.refusedKeys.add(key);
      onHeldSave(key, refused[0].n, { type: "refuse", error });
      return;
    }
    // Several checked rows share one line, like their other errors. So does a
    // row whose own picker is saving, because its hold must stay.
    const notes = refused.length > 0 ? [error] : [];
    if (blocked.length > 0) {
      notes.push(t("{count} not saved: {details}", {
        count: blocked.length,
        details: blocked.map((row) => `#${row.n} (${t("a status save is already in progress")})`).join(", "),
      }));
    }
    if (notes.length === 0) return;
    running.note = notes.join(" ");
    setBulkError(running.note);
  }

  async function commitArchive(rows: Application[], archive: boolean, onlyDeselect = false) {
    if (rows.length === 0 || runningSave.current) return;
    const keys = rows.map((row) => applicationKey(row));
    // It writes no status, so it has no rows a status key could agree with.
    const running: RunningStatusSave = { status: "", keys: new Set(), refusedKeys: new Set(), note: "" };
    runningSave.current = running;
    setBulkBusy(true);
    setBulkError("");
    // Batches the server confirmed. Declared outside the try so a request that
    // throws (network drop) reconciles them too, not only an HTTP error.
    const doneKeys: string[] = [];
    const reconcileDone = () => {
      if (doneKeys.length === 0) return;
      setSelected((current) => new Set([...current].filter((key) => !doneKeys.includes(key))));
      startTransition(() => {
        showArchived({ keys: doneKeys, archived: archive });
        router.refresh();
      });
    };
    try {
      // The API takes at most ARCHIVE_MAX_KEYS keys per request: send big selections
      // in batches and stop at the first failure, keeping what was not saved selected.
      for (const batch of inBatches(keys, ARCHIVE_MAX_KEYS)) {
        const response = await fetch("/api/pipeline/archive", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keys: batch, archived: archive }),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.ok !== true) {
          showSaveError(running, typeof result?.error === "string" ? result.error : t("Could not save the archive. Please try again."));
          reconcileDone();
          return;
        }
        doneKeys.push(...batch);
      }
      // A per-row action drops only its own row from the selection.
      if (onlyDeselect) {
        setSelected((current) => {
          const next = new Set(current);
          for (const key of keys) next.delete(key);
          return next;
        });
      } else {
        setSelected(new Set());
      }
      setAnnouncement(
        archive
          ? t.n(rows.length, "{n} application archived.", "{n} applications archived.")
          : t.n(rows.length, "{n} application restored.", "{n} applications restored."),
      );
      startTransition(() => {
        showArchived({ keys, archived: archive });
        router.refresh();
      });
    } catch {
      showSaveError(running, t("Could not save the archive. Please try again."));
      reconcileDone();
    } finally {
      runningSave.current = null;
      setBulkBusy(false);
    }
  }

  function requestStatus(rows: Application[], status: string, confirmed = false) {
    const gate = appliedWriteAllowed({ status, confirmed });
    const running = runningSave.current;
    // Applied asks first, and its Yes button waits for the running save. For a
    // row in that save the question would name a status it no longer has.
    if (running && (gate.write || rows.some((row) => running.keys.has(applicationKey(row))))) {
      appliedAskScope.current = null;
      setAppliedAsk(null);
      refuseStatus(rows, status, running);
      return;
    }
    if (!gate.write) {
      appliedAskScope.current = {
        selection: appliedSelectionToken(selectedRows.map((row) => applicationKey(row))),
        cursor,
        cursorKey: cursor >= 0 && filtered[cursor] ? applicationKey(filtered[cursor]) : "",
      };
      setAppliedAsk(rows);
      return;
    }
    appliedAskScope.current = null;
    setAppliedAsk(null);
    void commitStatus(rows, status);
  }

  const keyState = useRef({ visibleTab, displayMode, filtered, filteredKeys, cursor, selectedRows, isPending });
  const requestRef = useRef(requestStatus);
  const archiveRef = useRef(commitArchive);
  useLayoutEffect(() => {
    keyState.current = { visibleTab, displayMode, filtered, filteredKeys, cursor, selectedRows, isPending };
    requestRef.current = requestStatus;
    archiveRef.current = commitArchive;
  });
  // Stable for the memoized rows; the ref always calls the latest closure.
  const archiveRow = useCallback((row: Application, archive: boolean) => {
    void archiveRef.current([row], archive, true);
  }, []);
  const selectionToken = appliedSelectionToken(selectedRows.map((row) => applicationKey(row)));
  useEffect(() => {
    if (!appliedAsk || !appliedAskScope.current) return;
    if (!appliedPromptStale({
      askedSelection: appliedAskScope.current.selection,
      askedCursor: appliedAskScope.current.cursor,
      askedCursorKey: appliedAskScope.current.cursorKey,
      selection: selectionToken,
      cursor,
      cursorKey,
    })) return;
    appliedAskScope.current = null;
    setAppliedAsk(null);
  }, [appliedAsk, selectionToken, cursor, cursorKey]);
  useEffect(() => {
    if (!appliedAsk || appliedAsk.length === 0) return;
    appliedAskYesRef.current?.focus();
  }, [appliedAsk]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const state = keyState.current;
      if (state.visibleTab === "INBOX" || state.displayMode !== "table") return;
      const target = event.target;
      const typing = typingFromTarget(target instanceof Element ? {
        tagName: target.tagName,
        type: target instanceof HTMLInputElement ? target.type : undefined,
        isContentEditable: target instanceof HTMLElement && target.isContentEditable,
        ownKeys: Boolean(target.closest(OWN_KEYS_SELECTOR)),
      } : null);
      const command = trackerCommand({
        key: event.key,
        displayMode: state.displayMode,
        typing,
        composing: event.isComposing || event.key === "Process",
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        pending: state.isPending,
        repeat: event.repeat,
      });
      if (!command) return;
      if (command.name === "next" || command.name === "prev") {
        event.preventDefault();
        const delta = command.name === "next" ? 1 : -1;
        setCursorAnchor((anchor) => {
          const index = moveCursor(trackerCursorIndex(state.filteredKeys, anchor), state.filteredKeys.length, delta);
          return { index, key: state.filteredKeys[index] ?? "" };
        });
        return;
      }
      const rows = state.selectedRows.length > 0
        ? state.selectedRows
        : state.cursor >= 0 && state.filtered[state.cursor]
          ? [state.filtered[state.cursor]]
          : [];
      if (rows.length === 0) return;
      event.preventDefault();
      requestRef.current(rows, command.status);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Remember the resolved position for the next fallback. If a row leaves
  // the tab, anchor to the replacement so it stays selected on later sorts.
  useLayoutEffect(() => {
    if (cursor !== cursorAnchor.index || cursorKey !== cursorAnchor.key) {
      setCursorAnchor({ index: cursor, key: cursorKey });
    }
  }, [cursor, cursorKey, cursorAnchor]);
  // Set when j/k moved to a row the window had not mounted. Once that row
  // mounts it is scrolled into view by its real height, which can differ from
  // the spacer's per-row guess.
  const cursorScrollPending = useRef(false);
  useEffect(() => {
    if (cursor < 0 || visibleTab === "INBOX") return;
    const row = document.querySelector('[data-tracker-cursor="true"]');
    if (row) {
      cursorScrollPending.current = false;
      row.scrollIntoView({ block: "nearest" });
      return;
    }
    // The cursor row is outside the window, so it has no element yet. Scroll
    // to where the spacer puts it. The scroll listener then mounts it.
    const body = bodyRef.current;
    if (!body || body.hidden) return;
    cursorScrollPending.current = true;
    const top = body.getBoundingClientRect().top + window.scrollY + cursor * rowPx;
    if (top < window.scrollY) window.scrollTo({ top });
    else window.scrollTo({ top: top + rowPx - window.innerHeight });
    // Not keyed on rowPx: a new measurement must not move the page.
  }, [cursor, cursorKey, visibleTab]);
  useLayoutEffect(() => {
    if (!cursorScrollPending.current) return;
    const row = document.querySelector('[data-tracker-cursor="true"]');
    if (!row) return;
    cursorScrollPending.current = false;
    row.scrollIntoView({ block: "nearest" });
  }, [span.start, span.end]);

  return (
    <PageFrame width="wide">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl tracking-tight text-landing">{t("Pipeline")}</h1>
          <p className="mt-1 text-sm text-muted">
            {rich(t("{inbox} in inbox · {tracked} tracked"), {
              inbox: <span className="tabular-nums">{inboxCount}</span>,
              tracked: <span className="tabular-nums">{visibleApplications.length}</span>,
            })}
          </p>
        </div>
        {/* the tracker has its own search; the inbox brings its own facet filters */}
        {visibleTab !== "INBOX" && (
          <div className="flex items-center gap-2">
            <div className="relative w-64 max-w-[40vw]">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
              <input
                ref={searchInput}
                type="search"
                aria-label={t("Search applications")}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && q) {
                    e.preventDefault();
                    setQ("");
                  }
                }}
                placeholder={t("Search company or role…")}
                className="w-full rounded-md border border-border bg-surface/60 py-2 pl-9 pr-9 text-sm outline-none transition-colors placeholder:text-faint focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand/40 [&::-webkit-search-cancel-button]:appearance-none"
              />
              {q && (
                <button
                  type="button"
                  aria-label={t("Clear search")}
                  onClick={clearSearch}
                  className="absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-faint transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand/40"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              )}
            </div>
            <div className="flex items-center rounded-md border border-border bg-surface/60 p-0.5" role="group" aria-label={t("Pipeline view mode")}>
              <button
                type="button"
                aria-pressed={displayMode === "table"}
                onClick={() => setDisplayMode("table")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-xs font-medium transition-colors",
                  displayMode === "table" ? "bg-brand text-brand-foreground" : "text-muted hover:text-foreground",
                )}
              >
                <Table aria-hidden="true" className="size-3.5" />
                <span className="max-sm:sr-only">{t("Table")}</span>
              </button>
              <button
                type="button"
                aria-pressed={displayMode === "kanban"}
                onClick={() => setDisplayMode("kanban")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-xs font-medium transition-colors",
                  displayMode === "kanban" ? "bg-brand text-brand-foreground" : "text-muted hover:text-foreground",
                )}
              >
                <Kanban aria-hidden="true" className="size-3.5" />
                <span className="max-sm:sr-only">{t("Kanban")}</span>
              </button>
              <button
                type="button"
                aria-pressed={displayMode === "timeline"}
                onClick={() => setDisplayMode("timeline")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-xs font-medium transition-colors",
                  displayMode === "timeline" ? "bg-brand text-brand-foreground" : "text-muted hover:text-foreground",
                )}
              >
                <Calendar aria-hidden="true" className="size-3.5" />
                <span className="max-sm:sr-only">{t("Timeline")}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={downloadCsv}
              disabled={isPending || filtered.length === 0}
              title={t.n(filtered.length, "Download the {n} row shown as a CSV file", "Download the {n} rows shown as a CSV file")}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-surface/60 px-3 py-2 text-sm text-muted transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:justify-center max-sm:px-0"
            >
              <Download aria-hidden="true" className="size-4" />
              <span className="max-sm:sr-only">{t("Download CSV")}</span>
            </button>
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {visibleTab !== "INBOX" && <label className="inline-flex items-center gap-2 text-xs text-muted">
          {t("Score")}
          <select
            aria-label={t("Minimum score")}
            value={minFilter ?? ""}
            onChange={(event) => setParams({ min: event.target.value === "" ? null : event.target.value })}
            className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground"
          >
            <option value="">{t("Any")}</option>
            {minFilter != null && !SCORE_FLOORS.includes(minFilter) && (
              <option value={String(minFilter)}>{minFilter}+</option>
            )}
            {SCORE_FLOORS.map((floor) => (
              <option key={floor} value={String(floor)}>{floor.toFixed(1)}+</option>
            ))}
          </select>
        </label>}
        {visibleTab !== "INBOX" && commuteOn && (
          <fieldset className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <legend className="sr-only">{t("Commute filter")}</legend>
            <label className="inline-flex items-center gap-2">
              {t("Commute")}
              <select
                aria-label={t("Maximum commute")}
                value={maxCommute ?? ""}
                onChange={(event) => setParams({ commute: event.target.value === "" ? null : event.target.value })}
                className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground"
              >
                <option value="">{t("Any")}</option>
                {maxCommute != null && !COMMUTE_LIMITS.includes(maxCommute) && (
                  <option value={String(maxCommute)}>{t("≤ {minutes} min", { minutes: maxCommute })}</option>
                )}
                {COMMUTE_LIMITS.map((limit) => (
                  <option key={limit} value={String(limit)}>{t("≤ {minutes} min", { minutes: limit })}</option>
                ))}
              </select>
            </label>
            <label className={cn("inline-flex items-center gap-1.5 max-sm:min-h-[44px]", maxCommute == null && "opacity-60")} title={maxCommute == null ? t("Set a maximum commute first") : undefined}>
              <input
                type="checkbox"
                checked={commuteRemote}
                disabled={maxCommute == null}
                onChange={(event) => setParams({ noremote: event.target.checked ? null : "1" })}
              />
              {t("Include remote")}
            </label>
            <label className={cn("inline-flex items-center gap-1.5 max-sm:min-h-[44px]", maxCommute == null && "opacity-60")} title={maxCommute == null ? t("Set a maximum commute first") : undefined}>
              <input
                type="checkbox"
                checked={commuteUnknown}
                disabled={maxCommute == null}
                onChange={(event) => setParams({ nounknown: event.target.checked ? null : "1" })}
              />
              {t("Include unknown")}
            </label>
          </fieldset>
        )}
        {visibleTab !== "INBOX" && shiftOn && SHIFT_FILTERS.map(({ param, values }) => (
          <label key={param} className="inline-flex items-center gap-2 text-xs text-muted">
            {shiftFilterName(t, param)}
            <select
              value={shiftFilter[param] ?? ""}
              onChange={(event) => setParams({ [param]: event.target.value || null })}
              className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground"
            >
              <option value="">{t("Any")}</option>
              {values.map((value) => (
                <option key={value} value={value}>{shiftValueLabel(t, value)}</option>
              ))}
            </select>
          </label>
        ))}
        {visibleTab !== "INBOX" && (
          <label
            className={cn("inline-flex items-center gap-2 text-xs text-muted", displayMode === "timeline" && "opacity-60")}
            title={displayMode === "timeline" ? t("Timeline shows newest applications first") : undefined}
          >
            {t("Sort")}
            <select
              aria-label={t("Sort tracked roles")}
              disabled={displayMode === "timeline"}
              value={`${sort.key}:${sort.dir}`}
              onChange={(event) => {
                const [key, dir] = event.target.value.split(":");
                setParams({ sort: key, dir: Number(dir) });
              }}
              className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground disabled:cursor-not-allowed"
            >
              {!PHONE_SORTS.some((option) => option.value === `${sort.key}:${sort.dir}`) && (
                <option value={`${sort.key}:${sort.dir}`}>{sort.key}</option>
              )}
              {PHONE_SORTS.map((option) => (
                <option key={option.value} value={option.value}>{t(option.label)}</option>
              ))}
            </select>
          </label>
        )}
        {views.map((view) => {
          const active = view.tab === tab && view.q === q && view.min === minFilter && view.sort === sort.key && view.dir === sort.dir;
          return (
            <span key={view.name} className={cn("inline-flex items-center rounded-full border", active ? "border-brand/40 bg-brand-soft" : "border-border bg-surface/60")}>
              <button type="button" onClick={() => applySaved(view)} className="px-2.5 py-1 text-xs font-medium text-foreground">
                {view.name}
              </button>
              <button type="button" aria-label={t("Remove view {name}", { name: view.name })} onClick={() => removeSavedView(view.name)} className="px-1.5 text-xs text-faint hover:text-foreground">
                ×
              </button>
            </span>
          );
        })}
        {naming ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              saveCurrentView(draftName);
            }}
            className="inline-flex items-center gap-2"
          >
            <input
              aria-label={t("View name")}
              value={draftName}
              autoFocus
              onChange={(event) => setDraftName(event.target.value)}
              className="w-36 rounded-md border border-border bg-surface px-2 py-1 text-sm outline-none focus:border-brand/50"
            />
            <button type="submit" className="text-xs font-medium text-brand-text">{t("Save")}</button>
            <button type="button" onClick={() => { setNaming(false); setDraftName(""); setViewError(""); }} className="text-xs text-muted">{t("Cancel")}</button>
          </form>
        ) : (
          <button type="button" onClick={() => { setViewError(""); setNaming(true); }} className="rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted hover:text-foreground">
            {t("Save view")}
          </button>
        )}
        {viewError && <span role="alert" className="text-xs text-red-500">{viewError}</span>}
        {removalWarning && <span role="alert" className="text-xs text-red-500">{removalWarning}</span>}
      </div>

      <PipelineHealthLine facts={healthFacts} className="mt-4" />

      {/* tabs */}
      <div className="mt-4 flex min-w-0 flex-nowrap gap-1 overflow-x-auto overflow-y-hidden border-b border-border">
        {PIPELINE_TABS.map((tabKey) => {
          const count =
            tabKey === "INBOX"
              ? inboxCount
              : tabKey === "ALL"
                ? listedRows(activeRows(visibleApplications, archivedSet), hiddenRows, "ALL", showHidden).length
                : tabKey === "ARCHIVED"
                  ? archivedCount
                  : showHidden || !tabHidesRows(tabKey)
                    ? (tabCounts.get(tabKey) ?? 0)
                    : (tabCounts.get(tabKey) ?? 0) - (hiddenCounts.get(tabKey) ?? 0);
          // ARCHIVED stays visible even when empty so the archive is always one click away.
          if (tabKey === "OTHER" && count === 0 && visibleTab !== "OTHER") return null;
          if (!showEmptyTabs && emptyTabs.includes(tabKey)) return null;
          return (
            <button
              key={tabKey}
              type="button"
              ref={tab === tabKey ? activeTab : undefined}
              aria-pressed={visibleTab === tabKey}
              title={tabMeaning(tabKey)}
              onClick={() => setParams({ tab: tabKey === "INBOX" ? null : tabKey })}
              className={cn(
                // gap-1, not a whitespace text node: flex containers drop
                // whitespace-only anonymous items, which rendered "INBOX0".
                "-mb-px inline-flex shrink-0 items-center justify-center gap-1 border-b-2 px-3 py-2 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                visibleTab === tabKey
                  ? "border-brand text-foreground"
                  : count === 0
                    ? "border-transparent text-faint hover:text-foreground"
                    : "border-transparent text-muted hover:text-foreground",
              )}
            >
              {tabKey} <span className="text-faint tabular-nums">{count}</span>
            </button>
          );
        })}
        {emptyTabs.length > 0 && (
          <button
            type="button"
            aria-expanded={showEmptyTabs}
            onClick={() => setShowEmptyTabs((open) => !open)}
            className="-mb-px inline-flex shrink-0 items-center border-b-2 border-transparent px-3 py-2 text-xs text-faint transition-colors hover:text-foreground max-sm:min-h-[44px]"
          >
            {showEmptyTabs ? "Hide empty stages" : `+ ${emptyTabs.length} empty ${emptyTabs.length === 1 ? "stage" : "stages"}`}
          </button>
        )}
      </div>

      {tab !== "INBOX" && hiddenOnTab > 0 && (
        <button
          type="button"
          aria-pressed={showHidden}
          onClick={() => setParams({ closed: showHidden ? null : "1" })}
          className="mt-2 text-xs text-brand-text underline-offset-2 hover:underline max-sm:min-h-[44px]"
        >
          {`${showHidden ? "Hide" : "Show"} ${hiddenOnTab} ${tab === "ALL" ? "closed, skipped, or discarded" : "closed"} ${hiddenOnTab === 1 ? "posting" : "postings"}`}
        </button>
      )}

      {/* What the open tab means, in the reader's words, with the full key one tap away. */}
      <details className="group mt-2 text-[13px] text-muted">
        <summary className="flex cursor-pointer list-none items-baseline gap-2 py-1 max-sm:min-h-[44px] max-sm:items-center">
          <span className="min-w-0 flex-1">
            <span className="font-medium text-foreground">{visibleTab}:</span> {tabMeaning(visibleTab)}
          </span>
          <span className="shrink-0 text-xs text-brand-text group-open:hidden">What do these mean?</span>
          <span className="hidden shrink-0 text-xs text-brand-text group-open:inline">Hide key</span>
        </summary>
        <div className="mb-2 mt-1 rounded-xl border border-border bg-surface/50 px-4 py-3">
          <p>
            <span className="font-medium text-foreground">Score</span> is the fit out of 5 from the evaluation report: {scoreLegendSentence()}.{" "}
            <span className="font-medium text-foreground">No score</span> {NO_SCORE_KEY}
          </p>
          <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {PIPELINE_TABS.filter((t) => t !== "OTHER" || (tabCountOf.OTHER ?? 0) > 0).map((t) => (
              <div key={t} className="flex gap-2">
                <dt className="w-24 shrink-0 text-xs font-medium uppercase tracking-wide text-foreground">{t}</dt>
                <dd className="min-w-0">{tabMeaning(t)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </details>

      <p role="status" className="sr-only">{announcement}</p>

      {visibleTab !== "INBOX" && commuteError && (
        <p role="alert" className="mt-3 text-xs text-red-500">{commuteError}</p>
      )}

      {visibleTab !== "INBOX" && (minFilter != null || maxCommute != null || shiftFiltered) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-faint">{t("Filtered:")}</span>
          {minFilter != null && (
            <button
              type="button"
              onClick={() => setParams({ min: null })}
              className="inline-flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-text transition-colors hover:bg-brand/15"
              title={t("Clear score filter")}
            >
              {t("score ≥ {min}", { min: minFilter.toFixed(1) })}
              <X className="size-3" />
            </button>
          )}
          {maxCommute != null && (
            <button
              type="button"
              onClick={clearCommute}
              className="inline-flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-text transition-colors hover:bg-brand/15"
              title={t("Clear commute filter")}
            >
              {t("commute ≤ {minutes} min", { minutes: maxCommute })}
              {!commuteRemote && <span className="font-normal">{t("· no remote")}</span>}
              {!commuteUnknown && <span className="font-normal">{t("· no unknown")}</span>}
              <X className="size-3" />
            </button>
          )}
          {SHIFT_FILTERS.map(({ param }) => {
            const value = shiftFilter[param];
            return value === null ? null : (
              <button
                key={param}
                type="button"
                onClick={() => setParams({ [param]: null })}
                className="inline-flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-text transition-colors hover:bg-brand/15"
                title={t("Clear this filter")}
              >
                {shiftFilterName(t, param)}: {shiftValueLabel(t, value)}
                <X className="size-3" />
              </button>
            );
          })}
        </div>
      )}

      {visibleTab !== "INBOX" && (
        <p role="status" className={cn("text-xs tabular-nums text-muted", empty ? "sr-only" : filterStatus && "mt-3")}>
          {filterStatus}
        </p>
      )}

      {visibleTab !== "INBOX" && selectedRows.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface/60 px-3 py-2 text-sm">
          <span className="tabular-nums">{t("{count} selected", { count: selectedRows.length })}</span>
          <select
            aria-label={t("Status for selected applications")}
            value={bulkStatus}
            onChange={(e) => setBulkStatus(e.target.value)}
            disabled={bulkBusy}
            className="rounded-md border border-border bg-surface px-2 py-1 text-sm"
          >
            <option value="">{t("Set status…")}</option>
            {CANONICAL_STATES.map((s) => (
              <option key={s} value={s}>{translateStatus(t, s)}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => requestStatus(selectedRows, bulkStatus)}
            disabled={!bulkStatus || bulkBusy}
            className="rounded-md border border-brand/40 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-text disabled:opacity-50"
          >
            {bulkBusy ? t("Saving…") : t("Apply")}
          </button>
          {(() => {
            const restore = selectedRows.every((r) => archivedSet.has(applicationKey(r)));
            return (
              <button
                type="button"
                onClick={() => void commitArchive(selectedRows, !restore)}
                disabled={bulkBusy}
                title={restore ? t("Show these again on the ALL tab") : t("Hide these from the ALL tab. Status and report are kept.")}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:border-brand/40 hover:text-brand-text disabled:opacity-50"
              >
                {restore ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
                {restore ? t("Unarchive") : t("Archive")}
              </button>
            );
          })()}
          {selectedRows.length >= 2 && selectedRows.length <= COMPARE_MAX && (
            <Link
              href={`/pipeline/compare?n=${selectedRows.map((r) => r.n).join(",")}${liveListQuery ? `&${liveListQuery}` : ""}`}
              onClick={syncTypedSearch}
              className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:border-brand/40 hover:text-brand-text"
            >
              {t("Compare")}
            </Link>
          )}
          <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-muted hover:text-foreground">
            {t("Clear")}
          </button>
        </div>
      )}

      {visibleTab !== "INBOX" && appliedAsk && appliedAsk.length > 0 && (
        <div role="alert" className="mt-3 rounded-md border border-border bg-surface px-3 py-2">
          <p className="text-xs text-foreground">{appliedWriteAllowed({ status: "Applied", confirmed: false }).prompt}</p>
          <div className="mt-2 flex items-center gap-2">
            <button
              ref={appliedAskYesRef}
              type="button"
              disabled={bulkBusy}
              onClick={() => requestStatus(appliedAsk, "Applied", true)}
              className="rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-brand-foreground disabled:opacity-60"
            >
              {appliedWriteAllowed({ status: "Applied", confirmed: false }).yesLabel}
            </button>
            <button type="button" disabled={bulkBusy} onClick={() => setAppliedAsk(null)} className="text-xs text-muted hover:text-foreground disabled:opacity-60">
              {t("Not yet")}
            </button>
          </div>
        </div>
      )}

      {visibleTab !== "INBOX" && archiveError && (
        <p role="alert" className="mt-2 text-xs text-red-500">
          {t("The archive file could not be read, so archived rows show on the ALL tab. Fix data/pipeline-archive.json to restore it: {reason}", { reason: archiveError })}
        </p>
      )}
      {visibleTab !== "INBOX" && bulkError && (
        <p role="alert" className="mt-2 text-xs text-red-500">{bulkError}</p>
      )}

      {visibleTab !== "INBOX" && offscreenFailures.length > 0 && (
        <div className="mt-3 space-y-1">
          {offscreenFailures.map((failure) => (
            <p key={failure.key} role="alert" className="text-xs text-red-500">
              {failure.refused ? failure.error : t("Application #{n} was not saved. {error}", { n: failure.n, error: failure.error })}
            </p>
          ))}
        </div>
      )}

      <PipelineAddUrl />

      {visibleTab !== "INBOX" && displayMode === "table" && (
        <p className="mt-2 text-xs text-faint max-sm:hidden">{t("j and k move. 1 Evaluated, 2 Applied, 3 Responded, 4 Interview, 5 Offer, 6 Rejected, 7 Discarded, 8 SKIP. Shift-click selects the rows in between.")}</p>
      )}

      {visibleTab === "INBOX" ? (
        /* ── Inbox: the triage surface (Abundance → Triage → Shortlist → Score) ── */
        <>
          {inbox === null ? (
            <div role="status" className="mt-4 overflow-x-auto rounded-2xl border border-border">
              <span className="sr-only">{t("Loading inbox…")}</span>
              <table aria-hidden="true" className="w-full min-w-[44rem] text-sm">
                <tbody className="divide-y divide-border">
                  <PipelineTableRowsSkeleton />
                </tbody>
              </table>
            </div>
          ) : (
            <>
              {inboxFitError && (
                <p role="alert" className="mt-2 whitespace-pre-wrap text-xs text-red-500">{inboxFitError}</p>
              )}
              <InboxTriage inbox={inbox} ages={inboxAges} triage={triage} scoreStates={scoreStates} />
              {inbox.length === 0 && <InboxEmpty tracked={visibleApplications.length} />}
            </>
          )}
        </>
      ) : isPending || filtered.length > 0 ? (
        displayMode === "kanban" ? (
          <PipelineKanbanView
            apps={filtered}
            detailQuery={detailQuery}
            heldSaves={heldSaves}
            onStatusSaved={onStatusSaved}
            onHeldSave={onHeldSave}
            onOpen={followDetail}
            onArm={stampDetail}
          />
        ) : displayMode === "timeline" ? (
          <PipelineTimelineView
            apps={filtered}
            detailQuery={detailQuery}
            heldSaves={heldSaves}
            onStatusSaved={onStatusSaved}
            onHeldSave={onHeldSave}
            onOpen={followDetail}
            onArm={stampDetail}
          />
        ) : (
        /* ── Tracker table ──
           overflow-x-auto, not overflow-hidden: the rounded corners still clip,
           but a table too wide for the viewport can now be scrolled to instead
           of being silently cut off. min-w keeps the columns readable rather
           than letting w-full crush them on a phone. */
        <div className="mt-4 overflow-x-auto rounded-2xl border border-border">
          <table
            aria-label={t("Tracked applications")}
            aria-rowcount={filtered.length + 1}
            className={cn(
              "w-full text-sm sm:min-w-[44rem] min-[1440px]:table-fixed min-[1440px]:[&_th:nth-child(1)]:w-11 min-[1440px]:[&_th:nth-child(2)]:w-[4.5rem] min-[1440px]:[&_th:nth-child(5)]:w-[5.5rem] min-[1440px]:[&_th:nth-child(6)]:w-[14rem] min-[1440px]:[&_th:nth-child(7)]:w-[6.75rem] min-[1440px]:[&_th:nth-child(8)]:w-[6.75rem]",
              // The commute column sits before the resume column, so the resume width
              // sits after the Posted and Reposted columns. Fixed widths are laid out first and company and role
              // split what is left, so the new column's width comes out of those two.
              commuteOn
                ? "min-[1440px]:[&_th:nth-child(3)]:w-[16%] min-[1440px]:[&_th:nth-child(4)]:w-[22%] min-[1440px]:[&_th:nth-child(9)]:w-[6.75rem] min-[1440px]:[&_th:nth-child(10)]:w-[6.75rem] min-[1440px]:[&_th:nth-child(11)]:w-[5.5rem] min-[1440px]:[&_th:nth-child(12)]:w-[4.75rem]"
                : "min-[1440px]:[&_th:nth-child(3)]:w-[20%] min-[1440px]:[&_th:nth-child(4)]:w-[24%] min-[1440px]:[&_th:nth-child(9)]:w-[6.75rem] min-[1440px]:[&_th:nth-child(10)]:w-[6.75rem] min-[1440px]:[&_th:nth-child(11)]:w-[4.75rem]",
            )}
          >
            <thead className="bg-surface/60 text-left text-xs uppercase tracking-wide text-faint">
              <tr aria-rowindex={1}>
                <th className="w-8 px-3 py-2.5">
                  <input
                    type="checkbox"
                    aria-label={t("Select all shown applications")}
                    checked={allSelected}
                    onChange={() => setSelected(allSelected ? new Set() : new Set(filteredKeys))}
                  />
                </th>
                {HEADER_SORT_KEYS.map((k) => (
                  <th
                    key={k}
                    aria-sort={sort.key === k ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
                    className={cn(
                      "whitespace-nowrap px-4 py-2.5 font-medium max-sm:px-1.5",
                      (k === "date" || k === "applied" || k === "posted" || k === "reposted") && "hidden lg:table-cell",
                      // On a phone the role sits under the company and the row
                      // number is on that same line.
                      (k === "tracker" || k === "role") && "max-sm:hidden",
                    )}
                  >
                    <button
                      type="button"
                      className="inline-flex cursor-pointer select-none items-center gap-1 uppercase tracking-wide hover:text-foreground"
                      onClick={() => setParams({ sort: k, dir: sort.key === k ? sort.dir * -1 : -1 })}
                    >
                      {sortColumnLabel(t, k)}
                      <ChevronsUpDown aria-hidden="true" className="size-3" />
                    </button>
                  </th>
                ))}
                {commuteOn && <th className="whitespace-nowrap px-4 py-2.5 font-medium">{t("commute")}</th>}
                <th className="whitespace-nowrap px-4 py-2.5 font-medium max-sm:hidden">{t("resume")}</th>
              </tr>
            </thead>
            {/* Keep editors mounted while query navigation is pending: sorting
                must not discard an open editor or an in-flight status save. */}
            <tbody ref={bodyRef} className="divide-y divide-border" hidden={isPending} aria-busy={false}>
              {span.start > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={columnCount} style={{ height: span.start * rowPx, padding: 0, border: 0 }} />
                </tr>
              )}
              {mountedRows.map((r, i) => {
                // The cursor is an index into filtered, not into the window.
                const index = span.start + i;
                const key = applicationKey(r);
                return (
                  <TrackerRow
                    key={key}
                    r={r}
                    rowIndex={index}
                    selected={selected.has(key)}
                    isCursor={cursor === index}
                    hasCv={hasCv.has(r.n)}
                    archived={archivedSet.has(key)}
                    archiveBusy={bulkBusy}
                    onArchive={archiveRow}
                    commute={commuteOn ? (commute[r.n] ?? null) : undefined}
                    shift={shifts[r.n]}
                    detailQuery={detailQuery}
                    heldSave={heldSaves.get(key)}
                    onToggle={toggleRow}
                    onSaved={onStatusSaved}
                    onHeldSave={onHeldSave}
                    onOpen={followDetail}
                    onArm={stampDetail}
                  />
                );
              })}
              {span.end < filtered.length && (
                <tr aria-hidden="true">
                  <td colSpan={columnCount} style={{ height: (filtered.length - span.end) * rowPx, padding: 0, border: 0 }} />
                </tr>
              )}
            </tbody>
            {isPending && (
              <tbody className="divide-y divide-border" aria-busy="true">
                <PipelineTableRowsSkeleton trackerColumn />
              </tbody>
            )}
          </table>
        </div>
        )
      ) : trackerEmptyMessage({ shape: trackerShape, query, min: minFilter, tab }).kind === "filtered" ? (
        <div className="mt-4 rounded-2xl border border-dashed border-border bg-surface/30 px-6 py-12 text-center">
          <h2 className="font-display text-lg">{empty?.heading}</h2>
          {empty && empty.actions.length > 0 && (
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {empty.actions.map(({ label, run }, i) => (
                <button
                  key={label}
                  type="button"
                  onClick={run}
                  className={cn(
                    "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-brand/40",
                    i === 0
                      ? "border-brand/40 bg-brand-soft text-brand-text hover:bg-brand/15"
                      : "border-border text-muted hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <EmptyTracker shape={trackerShape} query={deferredQ} min={minFilter} tab={tab} />
      )}
    </PageFrame>
  );
}

const TrackerRow = memo(function TrackerRow({
  r,
  rowIndex,
  selected,
  isCursor,
  hasCv,
  archived,
  archiveBusy,
  onArchive,
  commute,
  shift,
  detailQuery,
  heldSave,
  onToggle,
  onSaved,
  onHeldSave,
  onOpen,
  onArm,
}: {
  r: Application;
  rowIndex: number;
  selected: boolean;
  isCursor: boolean;
  hasCv: boolean;
  archived: boolean;
  archiveBusy: boolean;
  onArchive: (r: Application, archive: boolean) => void;
  /** Drive time, or null when unknown. undefined: no commute plugin, so no cell. */
  commute?: CommuteCell | null;
  shift?: ShiftFields;
  detailQuery: string;
  heldSave?: { phase: "pending"; status: string } | { phase: "failed"; error: string };
  onToggle: (key: string, shift: boolean) => void;
  onSaved: (r: Application, status: string, restoreFocus: boolean) => void;
  onHeldSave: (
    key: string,
    n: string,
    event: { type: "start"; status: string } | { type: "fail"; error: string } | { type: "clear" },
  ) => void;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, n: string) => void;
  onArm: (event: PointerEvent<HTMLAnchorElement>, n: string) => void;
}) {
  const t = useT();
  const company = companyPresentation(r);
  const key = applicationKey(r);
  const detailHref = `/pipeline/${encodeURIComponent(r.n)}${detailQuery ? `?${detailQuery}` : ""}`;
  const posting = postingHref(r.url);
  const shiftText = shiftLabel(t, shift);
  const open = (event: MouseEvent<HTMLAnchorElement>) => onOpen(event, r.n);
  const arm = (event: PointerEvent<HTMLAnchorElement>) => onArm(event, r.n);
  return (
    <tr data-application-key={key} aria-rowindex={rowIndex + 2} data-tracker-cursor={isCursor ? "true" : undefined} className={cn("group transition-colors hover:bg-surface/40 max-sm:[&>td]:px-1.5 max-sm:[&>td:first-child]:pl-3", isCursor && "bg-brand-soft/60")}>
      <td className="w-8 px-3 py-3">
        <input
          type="checkbox"
          aria-label={t("Select {company}, {role} (#{n})", { company: company.label, role: r.role, n: r.n })}
          checked={selected}
          onChange={(event) => {
            const native = event.nativeEvent;
            onToggle(key, "shiftKey" in native && native.shiftKey === true);
          }}
        />
      </td>
      <td className="whitespace-nowrap px-4 py-3 font-medium tabular-nums max-sm:hidden">
        <Link href={detailHref} tabIndex={-1} onPointerDown={arm} onClick={open} className="transition-colors group-hover:text-brand-text">
          #{r.n}
        </Link>
      </td>
      <td className="px-4 py-3 font-medium max-sm:max-w-0 max-sm:w-full">
        <Link href={detailHref} onPointerDown={arm} onClick={open} className="flex items-center gap-2.5 min-w-0 transition-colors group-hover:text-brand-text min-[1440px]:w-full">
          <span className="shrink-0 max-sm:hidden"><CompanyLogo name={company.logoName} size={20} /></span>
          <span className="min-w-0 max-sm:flex-1 max-sm:[&>span]:max-w-none">
            <span className="block max-w-64 truncate min-[1440px]:min-w-0 min-[1440px]:flex-1 min-[1440px]:max-w-none" title={company.label}>{company.label}</span>
            <span className="block h-4 truncate text-xs font-normal text-muted sm:hidden">{r.role}</span>
          </span>
        </Link>
        {/* Every phone row has these three one-line rows: the windowed table places rows by one row's height. */}
        <span className="block truncate text-[11px] font-normal text-faint tabular-nums sm:hidden">
          <Link href={detailHref} tabIndex={-1} onPointerDown={arm} onClick={open} className="hover:underline">
            #{r.n}
          </Link>
          {r.date ? ` · ${t("Evaluated on {date}", { date: r.date })}` : ""}
        </span>
        <span className="block h-4 truncate text-[11px] font-normal text-faint tabular-nums sm:hidden">
          {r.postedAt ? t("Posted {date}", { date: r.postedAt }) : ""}
        </span>
        <span className="flex h-6 min-w-0 items-center gap-2 overflow-hidden text-xs font-normal sm:hidden">
          {r.closesAt ? <span className="shrink-0 text-[11px] text-faint tabular-nums">{t("Closes {date}", { date: r.closesAt })}</span> : null}
          {isReposted(r) && <Badge tone="info" title={t("Reposted {date}", { date: r.repostedAt ?? "" })}>{t("Reposted")}</Badge>}
          {posting && (
            <a href={posting} target="_blank" rel="noreferrer" title={posting} className="inline-flex min-w-0 items-center gap-1 text-brand-text hover:underline">
              <span className="truncate">{postingLabel(posting)}</span>
              <ExternalLink className="size-3 shrink-0" />
            </a>
          )}
        </span>
      </td>
      <td className="min-w-0 px-4 py-3 text-muted max-sm:hidden min-[1440px]:overflow-hidden">
        <div className="flex min-w-0 items-center gap-2">
          <Link href={detailHref} tabIndex={-1} onPointerDown={arm} onClick={open} className="block max-w-72 truncate min-[1440px]:min-w-[8rem] min-[1440px]:flex-1 min-[1440px]:max-w-none" title={r.role}>{r.role}</Link>
          {r.closesAt ? (
            <span className="whitespace-nowrap text-faint tabular-nums">{t("Closes {date}", { date: r.closesAt })}</span>
          ) : null}
          {shiftText && (
            // On the role's own line: the table window needs rows of one height.
            <span data-shift className="max-w-44 truncate text-xs text-faint" title={shiftText}>{shiftText}</span>
          )}
          {isReposted(r) && <Badge tone="info" title={t("Reposted {date}", { date: r.repostedAt ?? "" })}>{t("Reposted")}</Badge>}
          {posting && (
            <a
              href={posting}
              target="_blank"
              rel="noreferrer"
              title={posting}
              className="inline-flex max-[1439px]:shrink-0 items-center gap-1 text-xs text-brand-text hover:underline min-[1440px]:max-w-[40%] min-[1440px]:min-w-0 min-[1440px]:overflow-hidden"
            >
              <span className="min-[1440px]:min-w-0 min-[1440px]:truncate">{postingLabel(posting)}</span>
              <ExternalLink className="size-3 shrink-0" />
            </a>
          )}
        </div>
      </td>
      <td className="px-4 py-3">
        {scoreCell(r.score).scored ? (
          <Badge tone={scoreTone(r.score)}>{r.score}</Badge>
        ) : (
          <span title={NO_SCORE_TITLE} className="inline-block whitespace-nowrap rounded-md border border-dashed border-border px-1.5 py-0.5 text-xs text-muted">
            No score
          </span>
        )}
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-muted">
        <div className="flex items-center gap-1.5">
          <StatusSelect
            n={r.n}
            current={r.status}
            inline
            applicationLabel={`${company.label} — ${r.role} (#${r.n})`}
            heldSave={heldSave}
            onHeldSave={(event) => onHeldSave(key, r.n, event)}
            onSaved={(status, restoreFocus) => onSaved(r, status, restoreFocus)}
          />
          <button
            type="button"
            disabled={archiveBusy}
            onClick={() => onArchive(r, !archived)}
            aria-label={t(archived ? "Unarchive {company}, {role} (#{n})" : "Archive {company}, {role} (#{n})", { company: company.label, role: r.role, n: r.n })}
            title={archived ? t("Unarchive") : t("Archive")}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-faint transition-colors hover:bg-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-40"
          >
            {archived ? <ArchiveRestore aria-hidden="true" className="size-3.5" /> : <Archive aria-hidden="true" className="size-3.5" />}
          </button>
        </div>
      </td>
      <td className="hidden whitespace-nowrap px-4 py-3 text-faint tabular-nums lg:table-cell">{r.date}</td>
      <td className="hidden whitespace-nowrap px-4 py-3 text-faint tabular-nums lg:table-cell">{r.appliedDate || "—"}</td>
      <td className="hidden whitespace-nowrap px-4 py-3 text-faint tabular-nums lg:table-cell">{r.postedAt || "—"}</td>
      <td className="hidden whitespace-nowrap px-4 py-3 text-faint tabular-nums lg:table-cell">{r.repostedAt || "—"}</td>
      {commute !== undefined && (
        <td data-commute className="whitespace-nowrap px-4 py-3 text-muted tabular-nums">{commuteLabel(commute)}</td>
      )}
      <td className="whitespace-nowrap px-4 py-3 max-sm:hidden">
        {hasCv ? (
          <a
            href={`/api/cv-pdf?application=${encodeURIComponent(r.n)}`}
            target="_blank"
            rel="noreferrer"
            title={t("Open the tailored CV PDF")}
            className="inline-flex items-center gap-1.5 text-brand-text hover:underline"
          >
            <FileText aria-hidden="true" className="size-3.5" /> {t("PDF")}
          </a>
        ) : (
          <span className="text-faint">—</span>
        )}
      </td>
    </tr>
  );
});

function shiftFilterName(t: TranslateFn, param: (typeof SHIFT_FILTERS)[number]["param"]) {
  switch (param) {
    case "shift":
      return t("Shift");
    case "weekend":
      return t("Weekend work");
    case "employment":
      return t("Employment type");
  }
}

function emptyStateView(
  state: TrackerEmptyState,
  ctx: {
    tabLabel: string | null;
    query: string;
    minFilter: number | null;
    maxCommute: number | null;
    shiftFiltered: boolean;
    showAll: () => void;
    showHidden: () => void;
    clearSearch: () => void;
    clearMin: () => void;
    clearCommute: () => void;
    clearShift: () => void;
  },
): { heading: string; actions: { label: string; run: () => void }[] } {
  const copy = trackerEmptyPresentation(state, { tabLabel: ctx.tabLabel, query: ctx.query, minScore: ctx.minFilter, maxCommute: ctx.maxCommute, shiftFiltered: ctx.shiftFiltered });
  const run = {
    "show-all": ctx.showAll,
    "show-hidden": ctx.showHidden,
    "clear-search": ctx.clearSearch,
    "clear-min": ctx.clearMin,
    "clear-commute": ctx.clearCommute,
    "clear-shift": ctx.clearShift,
  };
  return {
    heading: copy.heading,
    actions: copy.actions.map((action) => ({ label: action.label, run: run[action.id] })),
  };
}

function EmptyTracker({
  shape,
  query,
  min,
  tab,
}: {
  shape: string;
  query: string;
  min: number | null;
  tab: string;
}) {
  const copy = trackerEmptyMessage({ shape, query, min, tab });
  return (
    <div
      role={copy.kind === "malformed" ? "alert" : "status"}
      className="mt-4 rounded-2xl border border-dashed border-border bg-surface/30 px-6 py-12 text-center"
    >
      <p className="font-display text-lg">{copy.title}</p>
      <p className="mx-auto mt-1 max-w-sm text-sm text-muted">{copy.detail}</p>
    </div>
  );
}

// Empty inbox. Self-sufficient for the mainstream user (a primary in-web action),
// honest for devs (the CLI/file path stays, demoted to progressive transparency).
function InboxEmpty({ tracked }: { tracked: number }) {
  const t = useT();
  return (
    <div className="dot-bg mt-4 overflow-hidden rounded-2xl border border-border bg-surface/50 bg-origin-border bg-gradient-to-tr from-brand/10 via-transparent to-transparent shadow-lg">
      <div className="flex items-center gap-2 border-b border-foreground/10 px-5 py-3">
        <span className="size-2.5 rounded-full bg-foreground/15" aria-hidden="true" />
        <span className="size-2.5 rounded-full bg-foreground/15" aria-hidden="true" />
        <span className="size-2.5 rounded-full bg-foreground/15" aria-hidden="true" />
        <span className="ml-3 font-mono text-xs tracking-wide text-muted">{t("career-ops · inbox")}</span>
      </div>
      <div className="px-6 py-10 text-center">
        <p className="font-display text-lg">
          {rich(t("Your <b>inbox</b> is empty."), { b: (c) => <span className="text-brand-text">{c}</span> })}
        </p>
        {tracked > 0 && (
          <p className="mx-auto mt-2 max-w-sm text-sm text-muted">
            {rich(
              t.n(
                tracked,
                "New postings land here. Your <a>{n} tracked role</a> is under All.",
                "New postings land here. Your <a>{n} tracked roles</a> are under All.",
              ),
              {
                a: (c) => (
                  <Link href="/pipeline?tab=ALL" className="font-medium text-brand-text underline-offset-2 hover:underline">
                    {c}
                  </Link>
                ),
              },
            )}
          </p>
        )}
        <p className="mx-auto mt-2 max-w-sm text-sm text-muted">{t("Find roles that match your CV — free, no tokens spent.")}</p>
        <Link
          href={pipelineFindRolesHref()}
          className="mt-5 inline-flex items-center gap-2 rounded-full bg-brand px-5 py-2.5 text-sm font-medium text-brand-foreground shadow-sm transition-all duration-200 hover:bg-brand-200 hover:-translate-y-0.5 hover:shadow-md"
        >
          <Compass className="size-4" /> {t("Find roles")} <ArrowRight className="size-4" />
        </Link>
        <p className="mx-auto mt-4 max-w-sm text-xs text-muted">
          {rich(t("Prefer the terminal? Run <code>career-ops scan</code>, or add job URLs to <code2>data/pipeline.md</code2>."), {
            code: (c) => <code className="rounded bg-surface-hover px-1 py-0.5 font-mono">{c}</code>,
            code2: (c) => <code className="rounded bg-surface-hover px-1 py-0.5 font-mono">{c}</code>,
          })}
        </p>
      </div>
    </div>
  );
}
