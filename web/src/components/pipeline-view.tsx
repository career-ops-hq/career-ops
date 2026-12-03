"use client";

import { memo, startTransition, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useOptimistic, useRef, useState, useTransition, type MouseEvent, type PointerEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search, ChevronsUpDown, X, Compass, ArrowRight, ExternalLink, Download, FileText } from "lucide-react";
import type { Application, AwaitingAge, InboxJob, TriageProfile } from "@/lib/career-ops";
import { Badge } from "@/components/ui/badge";
import { CompanyLogo } from "@/components/company-logo";
import { CANONICAL_STATES, scoreNum, scoreTone } from "@/lib/format";
import { StatusSelect } from "@/components/status-select";
import { applicationKey, applySavedStatus, saveStatuses } from "@/lib/pipeline-status.mjs";
import { InboxTriage } from "@/components/inbox/inbox-triage";
import { cn } from "@/lib/cn";
import { companyPresentation, companySearchText } from "@/lib/company-presentation.mjs";
import { PipelineTableRowsSkeleton } from "@/components/page-loading-skeletons";
import { startRouteProgress } from "@/components/route-progress";
import { sortRows } from "@/lib/core/pipeline-sort.mjs";
import { PageFrame } from "@/components/page-frame";
import { isHiddenRow, listedRows, tabHidesRows } from "@/lib/pipeline-freshness.mjs";
import { PIPELINE_TABS, pipelineQuery, pipelineTab, pipelineTabCounts, rowOnPipelineTab, tabStripScrollLeft, trackerDetailHref } from "@/lib/pipeline-navigation.mjs";
import { isSearchOnlyWrite, queryWithLiveSearch } from "@/lib/list-search-sync.mjs";
import { useListSearch } from "@/lib/use-list-search";
import { COMPARE_MAX } from "@/lib/pipeline-compare.mjs";
import { postingHref, postingLabel } from "@/lib/posting-url.mjs";
import { trackerCsv, trackerCsvFilename } from "@/lib/tracker-csv.mjs";
import { clampTrackerWindow, initialTrackerWindow, TRACKER_OVERSCAN, TRACKER_ROW_PX, trackerWindow } from "@/lib/tracker-window.mjs";
import { clearHeldSaves, excludeInFlightStatusRows, offscreenStatusFailures, reduceHeldSave } from "@/lib/status-save-hold.mjs";
import { moveCursor, typingFromTarget } from "@/lib/inbox-keys.mjs";
import { rangeKeys, selectionAfterFailedSave, trackerCommand, trackerCursorIndex } from "@/lib/tracker-keys.mjs";
import { appliedPromptStale, appliedSelectionToken, appliedWriteAllowed } from "@/lib/applied-confirm.mjs";
import { SCORE_FLOORS, keepsPendingNames, keepsStoredNames, normalizeView, omissionAfterAttempt, parseViews, removeView, savedViewPayload, upsertView, viewUpdates, viewsForMutation } from "@/lib/pipeline-views.mjs";
import { trackerEmptyPresentation, trackerEmptyState, type TrackerEmptyState } from "@/lib/tracker-empty-state.mjs";
import { trackerEmptyMessage } from "@/lib/tracker-empty.mjs";
import { listEntrySync } from "@/lib/history-back.mjs";
import { pipelineFindRolesHref } from "@/lib/scan-on-load.mjs";

type Tab = (typeof PIPELINE_TABS)[number];
type SavedView = NonNullable<ReturnType<typeof normalizeView>>;

const SORT_KEYS = ["tracker", "company", "role", "score", "status", "date", "applied"] as const;
// Two date columns need names that say which date. The keys stay as they are,
// since saved views and URLs carry them.
const COLUMN_LABELS: Partial<Record<(typeof SORT_KEYS)[number], string>> = { date: "evaluated", applied: "applied" };
const VIEWS_KEY = "career-ops:pipeline-views";
const REMOVAL_WARNING = "This removal is not saved yet. Reloading brings the view back.";
type SortKey = (typeof SORT_KEYS)[number];

const NO_HIDDEN_ROWS: Record<string, string> = {};

export function PipelineView({
  applications,
  inbox,
  inboxCount,
  inboxFitError = null,
  trackerShape = "rows",
  cvRows = [],
  inboxAges = {},
  hiddenRows = NO_HIDDEN_ROWS,
  triage,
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
  /** The candidate's own triage config (config/profile.yml) for the inbox's warnings. */
  triage?: TriageProfile;
}) {
  const hasCv = useMemo(() => new Set(cvRows), [cvRows]);
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startNavigation] = useTransition();
  const [pendingTab, setPendingTab] = useState<Tab | null>(null);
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
  const busyRef = useRef(false);

  // The URL is the SINGLE source of truth for tab/min/sort/dir, so the home stat
  // tiles' deep links AND the assistant's filterPipeline/navigate actions drive
  // the table identically (no useState mirror → no desync).
  const tab: Tab = pipelineTab(params.get("tab"));
  const visibleTab = isPending && pendingTab ? pendingTab : tab;
  const pMin = parseFloat(params.get("min") ?? "");
  const minFilter: number | null = Number.isFinite(pMin) ? pMin : null;
  const pSort = params.get("sort") ?? "";
  const sortKey: SortKey = (SORT_KEYS as readonly string[]).includes(pSort) ? (pSort as SortKey) : "score";
  const sortDir: 1 | -1 = params.get("dir") === "1" ? 1 : -1;
  const sort = { key: sortKey, dir: sortDir };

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


  const [stripFade, setStripFade] = useState({ start: false, end: false });
  useLayoutEffect(() => {
    const strip = activeTab.current?.parentElement;
    if (!strip) return;
    // Fade an edge only while there are tabs scrolled past it.
    const updateFade = () => {
      const start = strip.scrollLeft > 1;
      const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      setStripFade((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    // The tab value does not change when the window narrows, so the strip
    // measures itself again when its width changes.
    const place = () => {
      const button = activeTab.current;
      if (!button || button.parentElement !== strip) return;
      const left = tabStripScrollLeft(strip.getBoundingClientRect(), button.getBoundingClientRect(), strip.scrollLeft);
      if (left !== strip.scrollLeft) strip.scrollLeft = left;
      updateFade();
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(strip);
    strip.addEventListener("scroll", updateFade, { passive: true });
    return () => {
      observer.disconnect();
      strip.removeEventListener("scroll", updateFade);
    };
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
      if (action === "remove") setRemovalWarning(REMOVAL_WARNING);
      else setViewError("This view stays on this page only.");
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
      setViewError("Name the view first.");
      return;
    }
    const { stored, base } = mutationBase();
    const next = upsertView(base, view);
    const added = base.some((item) => item.name === view.name) || next.length > base.length;
    const allow = [...omittedWhileRejected.current];
    const pending = [...pendingWhileRejected.current];
    if (!added || !keepsStoredNames(next, stored, allow) || !keepsPendingNames(next, pending, allow)) {
      setViewError("Remove a view first.");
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
      setRemovalWarning(REMOVAL_WARNING);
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
    const updates = viewUpdates(view);
    setParams(updates);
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
  // Read through a ref so onStatusSaved keeps its identity across tab switches
  // and a memoized row on both tabs does not re-render for it.
  const tabRef = useRef(tab);
  useLayoutEffect(() => {
    tabRef.current = tab;
  }, [tab]);
  const onStatusSaved = useCallback(
    (r: Application, status: string, restoreFocus: boolean) => {
      const key = applicationKey(r);
      const focusedRow = document.activeElement?.closest("tr");
      const tab = tabRef.current;
      if (tab !== "ALL" && !rowOnPipelineTab(status, tab) && (restoreFocus || focusedRow?.dataset.applicationKey === key)) {
        activeTab.current?.focus();
      }
      setAnnouncement(`Application #${r.n} status saved as ${status}.`);
      startTransition(() => {
        showSavedStatus({ key, status });
        router.refresh();
      });
    },
    [router, showSavedStatus],
  );
  const onHeldSave = useCallback((
    key: string,
    n: string,
    event: { type: "start"; status: string } | { type: "fail"; error: string } | { type: "clear" },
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
  const hiddenCounts = useMemo(
    () => pipelineTabCounts(visibleApplications.filter((r) => isHiddenRow(r, hiddenRows))),
    [visibleApplications, hiddenRows],
  );
  const needle = query.toLowerCase();
  const matchesFilters = useCallback(
    (r: Application) => {
      if (minFilter != null) {
        const n = scoreOf(r.score);
        if (Number.isNaN(n) || n < minFilter) return false;
      }
      return !needle || searchTextOf(r).includes(needle);
    },
    [minFilter, needle, scoreOf, searchTextOf],
  );

  const onTab = useMemo(() => {
    if (tab === "INBOX") return [];
    if (tab === "ALL") return visibleApplications;
    return visibleApplications.filter((r) => rowOnPipelineTab(r.status, tab));
  }, [visibleApplications, tab]);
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

  const filtering = query !== "" || minFilter != null;
  const tabLabel = tab === "ALL" ? null : tab.charAt(0) + tab.slice(1).toLowerCase();
  // The empty state needs the All-tab match count. Memoize it with the same
  // inputs as the table filter so a keystroke, while the deferred query is
  // unchanged, does not scan the tracker again.
  const matchesInAll = useMemo(
    () => listedRows(visibleApplications, hiddenRows, "ALL", showHidden).filter(matchesFilters).length,
    [visibleApplications, hiddenRows, showHidden, matchesFilters],
  );
  const hiddenMatches = useMemo(
    () => (showHidden ? 0 : listedRows(visibleApplications, hiddenRows, "ALL", true).filter(matchesFilters).length - matchesInAll),
    [visibleApplications, hiddenRows, showHidden, matchesFilters, matchesInAll],
  );
  const emptyState =
    filtered.length > 0
      ? null
      : trackerEmptyState({ tabLabel, query, minScore: minFilter, matchesInAll, hiddenMatches });
  const searchInput = useRef<HTMLInputElement>(null);

  function clearSearch() {
    setQ("");
    searchInput.current?.focus();
  }

  const empty =
    emptyState &&
    emptyStateView(emptyState, {
      tabLabel,
      query,
      minFilter,
      showAll: () => setParams({ tab: "ALL" }),
      showHidden: () => setParams({ tab: "ALL", closed: "1" }),
      clearSearch,
      clearMin: () => setParams({ min: null }),
    });
  const filterStatus = isPending || !filtering ? "" : empty ? empty.heading : `${filtered.length} of ${tabRows.length} shown`;

  const filterKey = `${visibleTab}|${deferredQ}|${sort.key}|${sort.dir}|${minFilter ?? ""}|${filtered.length}`;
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
  // The checkbox, the sortable columns and the resume column.
  const columnCount = SORT_KEYS.length + 2;
  // Same test as the selection bar's selectedRows.length > 0.
  const hasSelection = useMemo(() => filtered.some((r) => selected.has(applicationKey(r))), [filtered, selected]);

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
  }, [filterKey, filtered.length, rowPx, heldSaves, bulkError, hasSelection]);

  // Memoized so a render that changes neither the rows nor the selection
  // (a tab-switch pending state, a cursor move) does not rescan the list.
  const selectedRows = useMemo(() => filtered.filter((r) => selected.has(applicationKey(r))), [filtered, selected]);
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

  async function commitStatus(rows: Application[], status: string) {
    if (!status || rows.length === 0 || busyRef.current) return;
    const { write, inFlight } = excludeInFlightStatusRows(rows, heldSaves, applicationKey);
    busyRef.current = true;
    setBulkBusy(true);
    setBulkError("");
    try {
      const { saved, failed } = await saveStatuses(write, status);
      const notSaved = [
        ...failed,
        ...inFlight.map((row) => ({ n: row.n, error: "a status save is already in progress" })),
      ];
      const failedNums = new Set(notSaved.map((f) => f.n));
      const savedNums = new Set(saved);
      setSelected((current) => new Set(selectionAfterFailedSave([...current], rows, failedNums, applicationKey)));
      if (notSaved.length > 0) {
        setBulkError(`${notSaved.length} not saved: ${notSaved.map((f) => `#${f.n} (${f.error})`).join(", ")}`);
      }
      if (saved.length > 0 || failed.length > 0) {
        setAnnouncement(`${saved.length} application${saved.length === 1 ? "" : "s"} set to ${status}.`);
      }
      // A row saved here no longer has an older failure to show.
      const savedKeys = write.filter((row) => savedNums.has(row.n)).map((row) => applicationKey(row));
      setHeldSaves((prev) => clearHeldSaves(prev, savedKeys));
      startTransition(() => {
        for (const row of write) {
          if (savedNums.has(row.n)) showSavedStatus({ key: applicationKey(row), status });
        }
        router.refresh();
      });
    } finally {
      busyRef.current = false;
      setBulkBusy(false);
    }
  }

  function requestStatus(rows: Application[], status: string, confirmed = false) {
    const gate = appliedWriteAllowed({ status, confirmed });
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

  const keyState = useRef({ visibleTab, filtered, filteredKeys, cursor, selectedRows, isPending });
  const requestRef = useRef(requestStatus);
  useLayoutEffect(() => {
    keyState.current = { visibleTab, filtered, filteredKeys, cursor, selectedRows, isPending };
    requestRef.current = requestStatus;
  });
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
      if (state.visibleTab === "INBOX") return;
      const target = event.target;
      const typing = typingFromTarget(target instanceof Element ? {
        tagName: target.tagName,
        type: target instanceof HTMLInputElement ? target.type : undefined,
        isContentEditable: target instanceof HTMLElement && target.isContentEditable,
        closestDialog: Boolean(target.closest("dialog, [role='dialog']")),
      } : null);
      const element = target instanceof Element ? target : null;
      const command = trackerCommand({
        key: event.key,
        typing,
        // A focused link or button activates on Enter by itself.
        control: Boolean(element?.closest("a, button, summary, [role='button'], [role='link'], [role='tab'], [role='option'], [role='menuitem']")),
        composing: event.isComposing || event.key === "Process",
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        pending: state.isPending,
        repeat: event.repeat,
      });
      if (!command) return;
      if (command.name === "next" || command.name === "prev") {
        if (state.filtered.length === 0) return;
        event.preventDefault();
        const delta = command.name === "next" ? 1 : -1;
        setCursorAnchor((anchor) => {
          const index = moveCursor(trackerCursorIndex(state.filteredKeys, anchor), state.filteredKeys.length, delta);
          return { index, key: state.filteredKeys[index] ?? "" };
        });
        return;
      }
      if (command.name === "open") {
        const row = state.cursor >= 0 ? state.filtered[state.cursor] : undefined;
        if (!row) return;
        event.preventDefault();
        // Click the row's own link so the list entry and typed search are
        // recorded the same way as a pointer click.
        const link = document.querySelector<HTMLAnchorElement>('[data-tracker-cursor="true"] a[data-row-open]');
        if (link) link.click();
        else routerRef.current.push(trackerDetailHref(row.n, paramsRef.current, qRef.current));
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
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="shrink-0">
          <h1 className="font-display text-2xl tracking-tight text-landing">Pipeline</h1>
          <p className="mt-1 text-sm text-muted">
            <span className="tabular-nums">{inboxCount}</span> in inbox ·{" "}
            <span className="tabular-nums">{visibleApplications.length}</span> tracked
          </p>
        </div>
        {/* the tracker has its own search; the inbox brings its own facet filters */}
        {visibleTab !== "INBOX" && (
          <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
            <div className="relative w-64 min-w-0 max-w-full max-sm:flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
              <input
                ref={searchInput}
                type="search"
                aria-label="Search applications"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && q) {
                    e.preventDefault();
                    setQ("");
                  }
                }}
                placeholder="Search company or role…"
                className="w-full rounded-md border border-border bg-surface/60 py-2 pl-9 pr-9 text-sm outline-none transition-colors placeholder:text-faint focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand/40 [&::-webkit-search-cancel-button]:appearance-none"
              />
              {q && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={clearSearch}
                  className="absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-faint transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand/40"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={downloadCsv}
              disabled={isPending || filtered.length === 0}
              title={`Download the ${filtered.length} row${filtered.length === 1 ? "" : "s"} shown as a CSV file`}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-surface/60 px-3 py-2 text-sm text-muted transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:justify-center max-sm:px-0 pointer-coarse:min-h-[44px]"
            >
              <Download aria-hidden="true" className="size-4" />
              <span className="max-sm:sr-only">Download CSV</span>
            </button>
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {visibleTab !== "INBOX" && <label className="inline-flex items-center gap-2 text-xs text-muted">
          Score
          <select
            aria-label="Minimum score"
            value={minFilter ?? ""}
            onChange={(event) => setParams({ min: event.target.value === "" ? null : event.target.value })}
            className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground pointer-coarse:min-h-[44px]"
          >
            <option value="">Any</option>
            {minFilter != null && !SCORE_FLOORS.includes(minFilter) && (
              <option value={String(minFilter)}>{minFilter}+</option>
            )}
            {SCORE_FLOORS.map((floor) => (
              <option key={floor} value={String(floor)}>{floor.toFixed(1)}+</option>
            ))}
          </select>
        </label>}
        {views.map((view) => {
          const active = view.tab === tab && view.q === q && view.min === minFilter && view.sort === sort.key && view.dir === sort.dir;
          return (
            <span key={view.name} className={cn("inline-flex items-center rounded-full border", active ? "border-brand/40 bg-brand-soft" : "border-border bg-surface/60")}>
              <button type="button" onClick={() => applySaved(view)} className="px-2.5 py-1 text-xs font-medium text-foreground">
                {view.name}
              </button>
              <button type="button" aria-label={`Remove view ${view.name}`} onClick={() => removeSavedView(view.name)} className="px-1.5 text-xs text-faint hover:text-foreground">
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
              aria-label="View name"
              value={draftName}
              autoFocus
              onChange={(event) => setDraftName(event.target.value)}
              className="w-36 rounded-md border border-border bg-surface px-2 py-1 text-sm outline-none focus:border-brand/50"
            />
            <button type="submit" className="text-xs font-medium text-brand-text pointer-coarse:min-h-[44px] pointer-coarse:px-2">Save</button>
            <button type="button" onClick={() => { setNaming(false); setDraftName(""); setViewError(""); }} className="text-xs text-muted pointer-coarse:min-h-[44px] pointer-coarse:px-2">Cancel</button>
          </form>
        ) : (
          <button type="button" onClick={() => { setViewError(""); setNaming(true); }} className="rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted hover:text-foreground pointer-coarse:min-h-[44px] pointer-coarse:px-4">
            Save view
          </button>
        )}
        {viewError && <span role="alert" className="text-xs text-red-500">{viewError}</span>}
        {removalWarning && <span role="alert" className="text-xs text-red-500">{removalWarning}</span>}
      </div>

      {/* tabs */}
      {/* The edge fade only shows when the strip is wider than the page, so
          a cut-off tab reads as scrollable. */}
      <div className="mt-6 border-b border-border">
      <div className="-mb-px flex min-w-0 flex-nowrap gap-1 overflow-x-auto overflow-y-hidden" style={tabStripFade(stripFade)}>
        {PIPELINE_TABS.map((t) => {
          const count =
            t === "INBOX"
              ? inboxCount
              : t === "ALL"
                ? listedRows(visibleApplications, hiddenRows, "ALL", showHidden).length
                : showHidden || !tabHidesRows(t)
                  ? (tabCounts.get(t) ?? 0)
                  : (tabCounts.get(t) ?? 0) - (hiddenCounts.get(t) ?? 0);
          if (t === "OTHER" && count === 0 && visibleTab !== "OTHER") return null;
          return (
            <button
              key={t}
              type="button"
              ref={tab === t ? activeTab : undefined}
              aria-pressed={visibleTab === t}
              onClick={() => setParams({ tab: t === "INBOX" ? null : t })}
              className={cn(
                // gap-1, not a whitespace text node: flex containers drop
                // whitespace-only anonymous items, which rendered "INBOX0".
                "inline-flex shrink-0 items-center justify-center gap-1 border-b-2 px-3 py-2 text-xs font-medium transition-colors max-sm:min-h-[44px] pointer-coarse:min-h-[44px]",
                visibleTab === t
                  ? "border-brand text-foreground"
                  : "border-transparent text-muted hover:text-foreground",
              )}
            >
              {t} <span className="text-faint tabular-nums">{count}</span>
            </button>
          );
        })}
      </div>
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

      <p role="status" className="sr-only">{announcement}</p>

      {visibleTab !== "INBOX" && minFilter != null && (
        <div className="mt-3 flex items-center gap-2">
          <span className="text-xs text-faint">Filtered:</span>
          <button
            type="button"
            onClick={() => setParams({ min: null })}
            className="inline-flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-text transition-colors hover:bg-brand/15"
            title="Clear score filter"
          >
            score ≥ {minFilter.toFixed(1)}
            <X className="size-3" />
          </button>
        </div>
      )}

      {visibleTab !== "INBOX" && (
        <p role="status" className={cn("text-xs tabular-nums text-muted", empty ? "sr-only" : filterStatus && "mt-3")}>
          {filterStatus}
        </p>
      )}

      {visibleTab !== "INBOX" && selectedRows.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface/60 px-3 py-2 text-sm">
          <span className="tabular-nums">{selectedRows.length} selected</span>
          <select
            aria-label="Status for selected applications"
            value={bulkStatus}
            onChange={(e) => setBulkStatus(e.target.value)}
            disabled={bulkBusy}
            className="rounded-md border border-border bg-surface px-2 py-1 text-sm"
          >
            <option value="">Set status…</option>
            {CANONICAL_STATES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => requestStatus(selectedRows, bulkStatus)}
            disabled={!bulkStatus || bulkBusy}
            className="rounded-md border border-brand/40 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-text disabled:opacity-50"
          >
            {bulkBusy ? "Saving…" : "Apply"}
          </button>
          {selectedRows.length >= 2 && selectedRows.length <= COMPARE_MAX && (
            <Link
              href={`/pipeline/compare?n=${selectedRows.map((r) => r.n).join(",")}${liveListQuery ? `&${liveListQuery}` : ""}`}
              onClick={syncTypedSearch}
              className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:border-brand/40 hover:text-brand-text"
            >
              Compare
            </Link>
          )}
          <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-muted hover:text-foreground">
            Clear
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
              Not yet
            </button>
          </div>
        </div>
      )}

      {visibleTab !== "INBOX" && bulkError && (
        <p role="alert" className="mt-2 text-xs text-red-500">{bulkError}</p>
      )}

      {visibleTab !== "INBOX" && offscreenFailures.length > 0 && (
        <div className="mt-3 space-y-1">
          {offscreenFailures.map((failure) => (
            <p key={failure.key} role="alert" className="text-xs text-red-500">
              Application #{failure.n} was not saved. {failure.error}
            </p>
          ))}
        </div>
      )}

      {visibleTab !== "INBOX" && (
        <p className="mt-2 text-xs text-faint pointer-coarse:hidden">j and k move, Enter opens. 1 Evaluated, 2 Applied, 3 Responded, 4 Interview, 5 Offer, 6 Rejected, 7 Discarded, 8 SKIP. Shift-click selects the rows in between.</p>
      )}

      {visibleTab === "INBOX" ? (
        /* ── Inbox: the triage surface (Abundance → Triage → Shortlist → Score) ── */
        <>
          {inbox === null ? (
            <div role="status" className="mt-4 overflow-x-auto rounded-2xl border border-border">
              <span className="sr-only">Loading inbox…</span>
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
              <InboxTriage inbox={inbox} ages={inboxAges} triage={triage} />
              {inbox.length === 0 && <InboxEmpty tracked={visibleApplications.length} />}
            </>
          )}
        </>
      ) : isPending || filtered.length > 0 ? (
        /* ── Tracker table ──
           overflow-x-auto, not overflow-hidden: the rounded corners still clip,
           but a table too wide for the viewport can now be scrolled to instead
           of being silently cut off. min-w keeps the columns readable rather
           than letting w-full crush them on a phone. Below sm each row is
           a card instead (same DOM, so the row window still measures it). */
        <div className="mt-4 overflow-x-auto rounded-2xl border border-border" style={TABLE_SCROLL_HINT}>
          <table
            aria-label="Tracked applications"
            aria-rowcount={filtered.length + 1}
            className="w-full min-w-[44rem] text-sm max-sm:block max-sm:min-w-0 min-[1440px]:table-fixed min-[1440px]:[&_th:nth-child(1)]:w-11 min-[1440px]:[&_th:nth-child(2)]:w-[6.5rem] min-[1440px]:[&_th:nth-child(3)]:w-[26%] min-[1440px]:[&_th:nth-child(4)]:w-[28%] min-[1440px]:[&_th:nth-child(5)]:w-[5.5rem] min-[1440px]:[&_th:nth-child(6)]:w-[14rem] min-[1440px]:[&_th:nth-child(7)]:w-[6.75rem] min-[1440px]:[&_th:nth-child(8)]:w-[6.75rem] min-[1440px]:[&_th:nth-child(9)]:w-[4.75rem]"
          >
            <thead className="bg-surface/60 text-left text-xs uppercase tracking-wide text-faint max-sm:block">
              <tr aria-rowindex={1} className="max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-1 max-sm:px-1">
                <th className="w-8 px-3 py-2.5 max-sm:px-2 max-sm:py-0">
                  <label className={CHECK_HIT}>
                    <input
                      type="checkbox"
                      aria-label="Select all shown applications"
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(filteredKeys))}
                      className={CHECK_BOX}
                    />
                  </label>
                </th>
                {SORT_KEYS.map((k) => (
                  <th
                    key={k}
                    aria-sort={sort.key === k ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
                    className={cn(
                      "whitespace-nowrap px-4 py-2.5 font-medium max-sm:px-2 max-sm:py-0",
                      (k === "date" || k === "applied") && "hidden lg:table-cell",
                    )}
                  >
                    <button
                      type="button"
                      className="inline-flex cursor-pointer select-none items-center gap-1 uppercase tracking-wide hover:text-foreground pointer-coarse:min-h-11"
                      onClick={() => setParams({ sort: k, dir: sort.key === k ? sort.dir * -1 : -1 })}
                    >
                      {COLUMN_LABELS[k] ?? k}
                      <ChevronsUpDown aria-hidden="true" className="size-3" />
                    </button>
                  </th>
                ))}
                <th className="whitespace-nowrap px-4 py-2.5 font-medium max-sm:hidden">resume</th>
              </tr>
            </thead>
            {/* Keep editors mounted while query navigation is pending: sorting
                must not discard an open editor or an in-flight status save. */}
            <tbody ref={bodyRef} className="divide-y divide-border max-sm:block" hidden={isPending} aria-busy={false}>
              {span.start > 0 && (
                <tr aria-hidden="true" className="max-sm:block">
                  <td colSpan={columnCount} className="max-sm:block" style={{ height: span.start * rowPx, padding: 0, border: 0 }} />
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
                <tr aria-hidden="true" className="max-sm:block">
                  <td colSpan={columnCount} className="max-sm:block" style={{ height: (filtered.length - span.end) * rowPx, padding: 0, border: 0 }} />
                </tr>
              )}
            </tbody>
            {isPending && (
              <tbody className="divide-y divide-border max-sm:block" aria-busy="true">
                <PipelineTableRowsSkeleton trackerColumn />
              </tbody>
            )}
          </table>
        </div>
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

// Row checkboxes get a 44px hit area on touch screens, phone or tablet.
const CHECK_HIT = "inline-flex items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const CHECK_BOX = "pointer-coarse:size-5";
// Below sm a row is a card: checkbox | company, #, score / role / status, PDF.
// The status cell (6th) is placed from here so its own class list stays as is.
const CARD_ROW = "max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] max-sm:items-start max-sm:gap-x-3 max-sm:gap-y-1.5 max-sm:px-3 max-sm:py-3 max-sm:[grid-template-areas:'check_company_num_score'_'check_role_role_role'_'check_status_status_cv'] max-sm:[&>td:nth-child(6)]:min-w-0 max-sm:[&>td:nth-child(6)]:whitespace-normal max-sm:[&>td:nth-child(6)]:p-0 max-sm:[&>td:nth-child(6)]:[grid-area:status]";

const FADE_PX = 28;
function tabStripFade({ start, end }: { start: boolean; end: boolean }) {
  if (!start && !end) return undefined;
  const mask = `linear-gradient(to right, ${start ? "transparent" : "#000"}, #000 ${start ? FADE_PX : 0}px, #000 calc(100% - ${end ? FADE_PX : 0}px), ${end ? "transparent" : "#000"})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

// Right/left shadows that show only while the table has columns scrolled out
// of view: the "local" covers scroll with the content and hide each shadow at
// its end of the scroll. Below sm the rows are cards and nothing scrolls.
const TABLE_SCROLL_HINT = {
  background: [
    "linear-gradient(to right, var(--bg) 30%, transparent) left center / 2.5rem 100% no-repeat local",
    "linear-gradient(to left, var(--bg) 30%, transparent) right center / 2.5rem 100% no-repeat local",
    "radial-gradient(farthest-side at 0 50%, color-mix(in srgb, var(--fg) 22%, transparent), transparent) left center / 0.875rem 100% no-repeat scroll",
    "radial-gradient(farthest-side at 100% 50%, color-mix(in srgb, var(--fg) 22%, transparent), transparent) right center / 0.875rem 100% no-repeat scroll",
  ].join(", "),
} as const;

const TrackerRow = memo(function TrackerRow({
  r,
  rowIndex,
  selected,
  isCursor,
  hasCv,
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
  const company = companyPresentation(r);
  const key = applicationKey(r);
  const detailHref = `/pipeline/${encodeURIComponent(r.n)}${detailQuery ? `?${detailQuery}` : ""}`;
  const posting = postingHref(r.url);
  const open = (event: MouseEvent<HTMLAnchorElement>) => onOpen(event, r.n);
  const arm = (event: PointerEvent<HTMLAnchorElement>) => onArm(event, r.n);
  return (
    <tr data-application-key={key} aria-rowindex={rowIndex + 2} data-tracker-cursor={isCursor ? "true" : undefined} className={cn("group transition-colors hover:bg-surface/40", CARD_ROW, isCursor && "bg-brand-soft/60")}>
      <td className="w-8 px-3 py-3 max-sm:w-auto max-sm:p-0 max-sm:[grid-area:check]">
        <label className={CHECK_HIT}>
          <input
            type="checkbox"
            aria-label={`Select ${company.label}, ${r.role} (#${r.n})`}
            checked={selected}
            onChange={(event) => {
              const native = event.nativeEvent;
              onToggle(key, "shiftKey" in native && native.shiftKey === true);
            }}
            className={CHECK_BOX}
          />
        </label>
      </td>
      <td className="whitespace-nowrap px-4 py-3 font-medium tabular-nums max-sm:self-center max-sm:p-0 max-sm:text-xs max-sm:text-faint max-sm:[grid-area:num]">
        <Link href={detailHref} tabIndex={-1} onPointerDown={arm} onClick={open} className="transition-colors group-hover:text-brand-text">
          #{r.n}
        </Link>
      </td>
      <td className="px-4 py-3 font-medium max-sm:min-w-0 max-sm:self-center max-sm:p-0 max-sm:[grid-area:company]">
        <Link href={detailHref} data-row-open="" onPointerDown={arm} onClick={open} className="flex items-center gap-2.5 min-w-0 transition-colors group-hover:text-brand-text min-[1440px]:w-full">
          <CompanyLogo name={company.logoName} size={20} />
          <span className="block max-w-64 truncate min-[1440px]:min-w-0 min-[1440px]:flex-1 min-[1440px]:max-w-none" title={company.label}>{company.label}</span>
        </Link>
      </td>
      <td className="min-w-0 px-4 py-3 text-muted min-[1440px]:overflow-hidden max-sm:p-0 max-sm:[grid-area:role]">
        <div className="flex min-w-0 items-center gap-2 max-sm:flex-wrap max-sm:gap-y-0.5 max-sm:[&>a:first-child]:max-w-full">
          <Link href={detailHref} tabIndex={-1} onPointerDown={arm} onClick={open} className="block max-w-72 truncate min-[1440px]:min-w-[8rem] min-[1440px]:flex-1 min-[1440px]:max-w-none" title={r.role}>{r.role}</Link>
          {r.closesAt ? (
            <span className="whitespace-nowrap text-faint tabular-nums">Closes {r.closesAt}</span>
          ) : null}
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
      <td className="px-4 py-3 max-sm:self-center max-sm:p-0 max-sm:[grid-area:score]">
        <Badge tone={scoreTone(r.score)}>{r.score || "—"}</Badge>
      </td>
      <td className="whitespace-nowrap px-4 py-3 text-muted">
        {/* contents: no box of its own, only the touch-size rules for the editor. */}
        <div className="contents pointer-coarse:[&_[data-status-editor]_button]:min-h-11 pointer-coarse:[&_[data-status-editor]_button]:min-w-11 pointer-coarse:[&_select]:min-h-11">
        <StatusSelect
          n={r.n}
          current={r.status}
          inline
          applicationLabel={`${company.label} — ${r.role} (#${r.n})`}
          heldSave={heldSave}
          onHeldSave={(event) => onHeldSave(key, r.n, event)}
          onSaved={(status, restoreFocus) => onSaved(r, status, restoreFocus)}
        />
        </div>
      </td>
      <td className="hidden whitespace-nowrap px-4 py-3 text-faint tabular-nums lg:table-cell">{r.date}</td>
      <td className="hidden whitespace-nowrap px-4 py-3 text-faint tabular-nums lg:table-cell">{r.appliedDate || "—"}</td>
      <td className="whitespace-nowrap px-4 py-3 max-sm:self-center max-sm:p-0 max-sm:[grid-area:cv]">
        {hasCv ? (
          <a
            href={`/api/cv-pdf?application=${encodeURIComponent(r.n)}`}
            target="_blank"
            rel="noreferrer"
            title="Open the tailored CV PDF"
            className="inline-flex items-center gap-1.5 text-brand-text hover:underline"
          >
            <FileText aria-hidden="true" className="size-3.5" /> PDF
          </a>
        ) : (
          <span className="text-faint">—</span>
        )}
      </td>
    </tr>
  );
});

function emptyStateView(
  state: TrackerEmptyState,
  ctx: {
    tabLabel: string | null;
    query: string;
    minFilter: number | null;
    showAll: () => void;
    showHidden: () => void;
    clearSearch: () => void;
    clearMin: () => void;
  },
): { heading: string; actions: { label: string; run: () => void }[] } {
  const copy = trackerEmptyPresentation(state, { tabLabel: ctx.tabLabel, query: ctx.query, minScore: ctx.minFilter });
  const run = {
    "show-all": ctx.showAll,
    "show-hidden": ctx.showHidden,
    "clear-search": ctx.clearSearch,
    "clear-min": ctx.clearMin,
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
  return (
    <div className="dot-bg mt-4 overflow-hidden rounded-2xl border border-border bg-surface/50 bg-origin-border bg-gradient-to-tr from-brand/10 via-transparent to-transparent shadow-lg">
      <div className="flex items-center gap-2 border-b border-foreground/10 px-5 py-3">
        <span className="size-2.5 rounded-full bg-foreground/15" aria-hidden="true" />
        <span className="size-2.5 rounded-full bg-foreground/15" aria-hidden="true" />
        <span className="size-2.5 rounded-full bg-foreground/15" aria-hidden="true" />
        <span className="ml-3 font-mono text-xs tracking-wide text-muted">career-ops · inbox</span>
      </div>
      <div className="px-6 py-10 text-center">
        <p className="font-display text-lg">
          Your <span className="text-brand-text">inbox</span> is empty.
        </p>
        {tracked > 0 && (
          <p className="mx-auto mt-2 max-w-sm text-sm text-muted">
            New postings land here. Your{" "}
            <Link href="/pipeline?tab=ALL" className="font-medium text-brand-text underline-offset-2 hover:underline">
              {tracked} tracked role{tracked === 1 ? "" : "s"}
            </Link>{" "}
            {tracked === 1 ? "is" : "are"} under All.
          </p>
        )}
        <p className="mx-auto mt-2 max-w-sm text-sm text-muted">Find roles that match your CV — free, no tokens spent.</p>
        <Link
          href={pipelineFindRolesHref()}
          className="mt-5 inline-flex items-center gap-2 rounded-full bg-brand px-5 py-2.5 text-sm font-medium text-brand-foreground shadow-sm transition-all duration-200 hover:bg-brand-200 hover:-translate-y-0.5 hover:shadow-md"
        >
          <Compass className="size-4" /> Find roles <ArrowRight className="size-4" />
        </Link>
        <p className="mx-auto mt-4 max-w-sm text-xs text-muted">
          Prefer the terminal? Run <code className="rounded bg-surface-hover px-1 py-0.5 font-mono">career-ops scan</code>, or add job URLs to{" "}
          <code className="rounded bg-surface-hover px-1 py-0.5 font-mono">data/pipeline.md</code>.
        </p>
      </div>
    </div>
  );
}
