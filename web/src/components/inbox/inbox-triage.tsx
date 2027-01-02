"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Undo2 } from "lucide-react";
import { evaluationGateForJob, evaluationNeedsReview } from "@/lib/job-gate.mjs";
import { browserEvaluations, browserFailure, browserHoldStands, refreshWhileVisible, scoresMayChange } from "@/lib/pipeline-health.mjs";
import { useJobs } from "@/components/jobs/job-store";
import type { AwaitingAge, InboxJob, TriageProfile } from "@/lib/career-ops";
import type { AtsSource } from "@/lib/explore";
import { ATS_SOURCES } from "@/lib/explore";
import { daysSince, eligibilityFromLocation, seniorityFromTitle, sourceFromUrl, SENIORITY_ORDER, type Seniority } from "@/lib/inbox";
import { LinkedInPaste } from "@/components/linkedin-paste";
import { orderInbox } from "@/lib/core/inbox-rank.mjs";
import { cursorAfterRemoval, inboxCommand, moveCursor, OWN_KEYS_SELECTOR, selectionWithout, typingFromTarget } from "@/lib/inbox-keys.mjs";
import { canScoreInboxJob, inboxScoreTarget, skippableJobs } from "@/lib/inbox-score-target.mjs";
import { FacetChips } from "./facet-chips";
import { TriageRow, type RowScore } from "./triage-row";
import { ShortlistTray, type ShortItem } from "./shortlist-tray";
import { cn } from "@/lib/cn";
import { estimateRunCost } from "@/lib/run-cost-estimate.mjs";
import { createInboxSkipActions, durabilityNotice, queueInboxSkip, reportSkipRejections, restoreSkippedUrls } from "@/lib/inbox-skip-client.mjs";
import { useEvaluationOptions } from "@/components/evaluation-options";
import { CONFIG_KEY, subscribeConfig } from "@/lib/config-events.mjs";
import { DEFAULT_INBOX_SORT, INBOX_SORT_STORAGE_KEY, readInboxSort, writeInboxSort } from "@/lib/inbox-sort-pref.mjs";
import { useT } from "@/components/i18n-provider";
import { inboxName } from "@/lib/inbox-name.mjs";

const SHORTLIST_KEY = "career-ops:shortlist";
const HIDDEN_KEY = "career-ops:hidden";
const BATCH = 20;
// Reading window.localStorage itself throws when storage is blocked.
function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}
type UndoNotice = { label: string; fn: () => Promise<void>; busy?: boolean; error?: string };

// The inbox as a TRIAGE surface: Abundance → Triage → Shortlist → Opt-in Score.
// Default is the best 20 fits (never the full wall). Newest is a view toggle; "Make default" saves the choice per browser.
// Free facets + Save/Skip narrow the list. Only "Score shortlist" spends tokens.
export function InboxTriage({
  inbox,
  ages = {},
  triage,
  scoreStates = {},
}: {
  inbox: InboxJob[];
  ages?: Record<string, AwaitingAge>;
  triage?: TriageProfile;
  scoreStates?: Record<string, { state: string; detail: string; startedAt: string }>;
}) {
  const router = useRouter();
  // Stable references: the hooks below depend on them, and a fresh [] per render
  // would recompute every row on every render.
  const authorizedRegions = useMemo(() => triage?.authorizedRegions ?? [], [triage]);
  const targetSeniority = triage?.targetSeniority ?? null;
  const t = useT();
  const { jobs, ready: jobsReady, startJob } = useJobs();
  const { sections, setSections } = useEvaluationOptions();
  // Serialize skip/undo per URL so a fast Undo cannot lose the race to Skip.
  const skipChain = useRef(new Map<string, Promise<void>>());
  const undoRunning = useRef(new Set<UndoNotice["fn"]>());
  const restoreRunning = useRef(false);

  // facets
  const [within, setWithin] = useState<number | null>(null);
  const [sources, setSources] = useState<Set<AtsSource>>(() => new Set());
  const [seniorities, setSeniorities] = useState<Set<Seniority>>(() => new Set());
  const [locQ, setLocQ] = useState("");
  const [kw, setKw] = useState("");
  const [showAll, setShowAll] = useState(false);
  // Both start on the default so server and client render the same; the mount
  // effect loads this browser's saved default. Picking a sort only changes the
  // view; "Make default" is what saves it.
  const [sortMode, setSortMode] = useState<"fit" | "newest">(DEFAULT_INBOX_SORT);
  const [defaultSort, setDefaultSort] = useState<"fit" | "newest">(DEFAULT_INBOX_SORT);
  const [defaultSaveFailed, setDefaultSaveFailed] = useState(false);
  const makeSortDefault = () => {
    // Storage unavailable: nothing is saved and the button stays, so it is not a silent no-op.
    if (writeInboxSort(browserStorage(), sortMode)) { setDefaultSort(sortMode); setDefaultSaveFailed(false); }
    else setDefaultSaveFailed(true);
  };

  // persisted triage state + ephemeral selection/undo
  const [shortlist, setShortlist] = useState<ShortItem[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [cursor, setCursor] = useState(-1);
  const [undo, setUndo] = useState<UndoNotice | null>(null);
  const [writeError, setWriteError] = useState("");
  // A row that changed in the file but could not be synced to disk: the change
  // stands (the row stays skipped/restored) and this sentence says what to check.
  const [writeWarning, setWriteWarning] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [hasCli, setHasCli] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const saved = readInboxSort(browserStorage());
    setSortMode(saved);
    setDefaultSort(saved);
    try {
      const s = localStorage.getItem(SHORTLIST_KEY);
      if (s) setShortlist(JSON.parse(s));
      const h = localStorage.getItem(HIDDEN_KEY);
      if (h) {
        const parsed = JSON.parse(h) as unknown;
        const urls = Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === "string") : [];
        const pending = new Set(inbox.map((j) => j.url));
        setHidden(urls.filter((u) => pending.has(u)));
      }
    } catch {
      /* ignore */
    }
    setLoaded(true);
    // First SSR inbox only — later refreshes prune via the inbox effect below.
  }, []);
  // Another tab saved a default: keep the pill honest. Only defaultSort follows;
  // sortMode stays, so this tab's current view is not changed under the user.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== INBOX_SORT_STORAGE_KEY) return;
      setDefaultSort(readInboxSort(browserStorage()));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  useEffect(() => {
    function read() {
      try {
        const raw = localStorage.getItem(CONFIG_KEY);
        setHasCli(!!(raw && JSON.parse(raw).cliId));
      } catch {
        setHasCli(false);
      }
    }
    read();
    return subscribeConfig(window, read);
  }, []);
  useEffect(() => {
    if (loaded) try { localStorage.setItem(SHORTLIST_KEY, JSON.stringify(shortlist)); } catch { /* quota */ }
  }, [shortlist, loaded]);
  useEffect(() => {
    if (loaded) try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden)); } catch { /* quota */ }
  }, [hidden, loaded]);
  // After SSR refresh, pipeline.md [x] rows are already gone from `inbox`.
  // Drop them from the localStorage cache so "N hidden" does not linger.
  useEffect(() => {
    const pending = new Set(inbox.map((j) => j.url));
    setHidden((h) => {
      const next = h.filter((u) => pending.has(u));
      return next.length === h.length ? h : next;
    });
  }, [inbox]);
  // auto-dismiss the undo toast
  useEffect(() => {
    if (!undo || undo.busy || undo.error) return;
    const timer = setTimeout(() => setUndo((current) => current?.fn === undo.fn && !current.busy && !current.error ? null : current), 5000);
    return () => clearTimeout(timer);
  }, [undo]);

  // The batch runner writes its state from a terminal, so a row it has not
  // finished with is re-read while the page is open.
  const scoringNow = scoresMayChange(scoreStates);
  useEffect(() => (scoringNow ? refreshWhileVisible(document, () => router.refresh()) : undefined), [scoringNow, router]);

  // stable "now" for freshness (per mount)
  const now = useMemo(() => Date.now(), []);

  // Dedupe by URL — pipeline.md can list the same posting twice; it's one job, so it
  // triages once (and Save/Skip/score, all keyed by URL, act on it coherently).
  const enriched = useMemo(() => {
    const seen = new Set<string>();
    const out: { job: InboxJob; source: AtsSource | null; seniority: Seniority | null; age: number | null; eligibility: "ok" | "warn" | null }[] = [];
    for (const job of inbox) {
      if (seen.has(job.url)) continue;
      seen.add(job.url);
      out.push({
        job,
        source: sourceFromUrl(job.url),
        seniority: seniorityFromTitle(job.role),
        age: daysSince(job.postedAt, now),
        eligibility: job.eligibility !== undefined ? job.eligibility : eligibilityFromLocation(job.location, authorizedRegions),
      });
    }
    return out;
  }, [inbox, now, authorizedRegions]);

  // EVALUADA lookup: the latest evaluate worker per posting URL (running → badge).
  const scoreByUrl = useMemo(() => {
    const best = new Map<string, (typeof jobs)[number]>();
    for (const j of jobs) {
      if (!j.input || j.kind !== "evaluate") continue;
      const ex = best.get(j.input);
      if (!ex || j.startedAt > ex.startedAt) best.set(j.input, j);
    }
    const m = new Map<string, RowScore>();
    for (const [url, j] of best) {
      m.set(url, { score: j.result?.score ?? null, tone: j.result?.tone ?? "muted", jobId: j.id, running: j.status === "running", reportN: j.reportN, needsReview: browserHoldStands({ needsReview: evaluationNeedsReview(j), startedAt: j.startedAt }, scoreStates[url]), startedAt: j.startedAt, question: evaluationGateForJob(j)?.message, ...browserFailure(j) });
    }
    return m;
  }, [jobs, scoreStates]);

  // facet options — only surface what's actually present in the (non-hidden) data
  const availSources = useMemo(() => {
    const set = new Set<AtsSource>();
    for (const e of enriched) if (e.source && !hidden.includes(e.job.url)) set.add(e.source);
    return ATS_SOURCES.filter((s) => set.has(s));
  }, [enriched, hidden]);
  const availSeniorities = useMemo(() => {
    const set = new Set<Seniority>();
    for (const e of enriched) if (e.seniority && !hidden.includes(e.job.url)) set.add(e.seniority);
    return SENIORITY_ORDER.filter((s) => set.has(s));
  }, [enriched, hidden]);

  const filtered = useMemo(
    () =>
      enriched.filter((e) => {
        if (hidden.includes(e.job.url)) return false;
        if (within != null && (e.age == null || e.age > within)) return false;
        if (sources.size && (!e.source || !sources.has(e.source))) return false;
        if (seniorities.size && (!e.seniority || !seniorities.has(e.seniority))) return false;
        if (locQ.trim() && !(e.job.location || "").toLowerCase().includes(locQ.trim().toLowerCase())) return false;
        if (kw.trim() && !`${inboxName(e.job).company} ${e.job.role}`.toLowerCase().includes(kw.trim().toLowerCase())) return false;
        return true;
      }),
    [enriched, hidden, within, sources, seniorities, locQ, kw],
  );

  // Fit order lives in core/inbox-rank.mjs. This is the only sort.
  const ordered = useMemo(() => orderInbox(filtered.map((entry) => ({
    ...entry,
    postedAt: entry.job.postedAt,
    fit: entry.job.fit ?? null,
  })), sortMode), [filtered, sortMode]);

  const anyFacet = within != null || sources.size > 0 || seniorities.size > 0 || locQ.trim() !== "" || kw.trim() !== "";
  // Keep the batch cap with filters on too: an uncapped match set buries
  // the rows after the list, the LinkedIn paste box included.
  const capped = !showAll;
  const visible = capped ? ordered.slice(0, BATCH) : ordered;
  const hiddenCount = hidden.length;
  const listTopRef = useRef<HTMLDivElement>(null);
  // Set by keyboard navigation only; clamp-driven cursor changes leave it false.
  const scrollToCursor = useRef(false);
  // Set when x removes the last row: the clamp that follows is the keyboard's own move.
  const scrollThroughClamp = useRef(false);

  useEffect(() => {
    setShowAll(false);
  }, [within, sources, seniorities, locQ, kw]);
  // Chip/facet changes only — scrolling on every locQ/kw keystroke pulls the
  // focused text input out of view while the user is still typing.
  useEffect(() => {
    if (within == null && sources.size === 0 && seniorities.size === 0) return;
    listTopRef.current?.scrollIntoView({ block: "nearest" });
  }, [within, sources, seniorities]);
  useEffect(() => {
    // A clamp after filtering must not scroll the page away from the filters.
    scrollToCursor.current = scrollThroughClamp.current;
    scrollThroughClamp.current = false;
    setCursor((index) => (visible.length === 0 ? -1 : index < 0 ? index : Math.min(index, visible.length - 1)));
  }, [visible.length]);
  useEffect(() => {
    if (cursor < 0 || !scrollToCursor.current) return;
    scrollToCursor.current = false;
    document.querySelector(`[data-triage-index="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const isShortlisted = (url: string) => shortlist.some((s) => s.url === url);

  const persistSkip = async (url: string, done: boolean) => {
    const unsynced = await queueInboxSkip(skipChain.current, url, done);
    // The change committed: the caller's state moves on. The warning from a
    // write that could not be synced to disk is only ever added here — a
    // restore answers one request per URL, and a clean answer (a row that was
    // already in that state writes nothing) says nothing about another URL's
    // warning. The warning is cleared when the operation starts.
    const warning = durabilityNotice(unsynced);
    if (warning) setWriteWarning(warning);
    router.refresh();
  };
  const handleUndo = async (notice: UndoNotice) => {
    if (undoRunning.current.has(notice.fn)) return;
    undoRunning.current.add(notice.fn);
    setUndo((current) => current?.fn === notice.fn ? { ...current, busy: true, error: undefined } : current);
    try {
      await notice.fn();
      setUndo((current) => current?.fn === notice.fn ? null : current);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : t("Could not undo this skip. Please try again.");
      setUndo((current) => current?.fn === notice.fn ? { ...current, busy: false, error } : current);
    } finally {
      undoRunning.current.delete(notice.fn);
    }
  };

  const save = (job: InboxJob) => {
    if (isShortlisted(job.url) || !canScoreInboxJob(scoreByUrl.get(job.url))) return;
    setShortlist((s) => [...s, { url: job.url, company: job.company, role: job.role }]);
  };
  const skip = (job: InboxJob) => {
    setWriteError("");
    setWriteWarning("");
    setSelected((current) => selectionWithout(current, job.url));
    setHidden((h) => (h.includes(job.url) ? h : [...h, job.url]));
    const actions = createInboxSkipActions((done) => persistSkip(job.url, done), () => {
      setHidden((h) => h.filter((u) => u !== job.url));
      setUndo((current) => current?.fn === notice.fn && !current.busy ? null : current);
      setWriteError(t("Could not skip {company}. Please try Skip again.", { company: inboxName(job).company }));
    });
    const notice: UndoNotice = {
      label: t("Skipped {company}", { company: inboxName(job).company }),
      fn: async () => {
        await actions.undo();
        setHidden((h) => h.filter((u) => u !== job.url));
      },
    };
    setUndo(notice);
    void actions.skip();
  };
  const restoreHidden = async () => {
    if (restoreRunning.current) return;
    restoreRunning.current = true;
    setRestoring(true);
    const urls = hidden;
    setWriteError("");
    setWriteWarning("");
    try {
      await Promise.all(urls.map((url) => persistSkip(url, false).then(() => {
        setHidden((h) => h.filter((u) => u !== url));
      }).catch(() => setWriteError(t("Some jobs could not be restored. Try restore again.")))));
    } finally {
      restoreRunning.current = false;
      setRestoring(false);
    }
  };
  const toggleSelect = (url: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(url)) n.delete(url);
      else n.add(url);
      return n;
    });
  const saveSelected = () => {
    const add = enriched
      .filter((e) => selected.has(e.job.url) && !isShortlisted(e.job.url) && canScoreInboxJob(scoreByUrl.get(e.job.url)))
      .map((e) => ({ url: e.job.url, company: e.job.company, role: e.job.role }));
    if (add.length) setShortlist((s) => [...s, ...add]);
    setSelected(new Set());
  };
  const skipUrls = (jobs: InboxJob[], label: string) => {
    const urls = [...new Set(jobs.map((job) => job.url))];
    if (urls.length === 0) return;
    setWriteError("");
    setWriteWarning("");
    setHidden((h) => [...h, ...urls.filter((url) => !h.includes(url))]);
    setSelected(new Set());
    const notice: UndoNotice = {
      label,
      fn: async () => {
        await restoreSkippedUrls(urls, (url) => persistSkip(url, false), (url) => {
          setHidden((h) => h.filter((item) => item !== url));
        });
      },
    };
    setUndo(notice);
    // Each failure shows as soon as that request rejects. A hung request must
    // not hide it. The page still refreshes once, after the whole batch settles.
    const alreadyHidden = new Set(hidden);
    const tasks = urls.map((url) => queueInboxSkip(skipChain.current, url, true));
    // A row that changed in the file but could not be synced to disk still
    // changed: the batch keeps its skips, and the sentence is shown as soon as
    // that request answers.
    for (const task of tasks) {
      void task.then((unsynced) => {
        const warning = durabilityNotice(unsynced);
        if (warning) setWriteWarning(warning);
      }, () => {});
    }
    void reportSkipRejections(
      tasks,
      (index) => {
        const url = urls[index];
        if (!alreadyHidden.has(url)) setHidden((h) => h.filter((item) => item !== url));
        setWriteError(t("Could not skip every selected role."));
        setUndo((current) => current?.fn === notice.fn ? { ...current, error: t("Could not skip every selected role.") } : current);
      },
    ).finally(() => router.refresh());
  };
  const skipSelected = () => {
    const jobs = skippableJobs(enriched.filter((e) => selected.has(e.job.url)).map((e) => e.job), scoreByUrl);
    skipUrls(jobs, t("Skipped {n}", { n: jobs.length }));
  };

  const keyActions = useRef({
    save, skip, skipSelected, selectedSize: selected.size, visible, cursor, capped, orderedLength: ordered.length, scoreByUrl,
  });
  useLayoutEffect(() => {
    keyActions.current = { save, skip, skipSelected, selectedSize: selected.size, visible, cursor, capped, orderedLength: ordered.length, scoreByUrl };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      const typing = typingFromTarget(target instanceof Element ? {
        tagName: target.tagName,
        type: target instanceof HTMLInputElement ? target.type : undefined,
        isContentEditable: target instanceof HTMLElement && target.isContentEditable,
        ownKeys: Boolean(target.closest(OWN_KEYS_SELECTOR)),
      } : null);
      const current = keyActions.current;
      const command = inboxCommand({
        key: event.key,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        typing,
        composing: event.isComposing || event.key === "Process",
        selected: current.selectedSize,
        repeat: event.repeat,
      });
      if (!command) return;
      if (command === "next" || command === "prev") {
        event.preventDefault();
        const delta = command === "next" ? 1 : -1;
        if (command === "next" && current.capped && current.cursor >= current.visible.length - 1 && current.orderedLength > current.visible.length) {
          setShowAll(true);
          return;
        }
        scrollToCursor.current = true;
        setCursor((index) => moveCursor(index, current.visible.length, delta));
        return;
      }
      if (command === "skip-selected") {
        event.preventDefault();
        current.skipSelected();
        return;
      }
      // With no cursor yet, s or x only shows it on the first row. Acting on a
      // row the user cannot see yet would save or skip it unseen.
      if (current.cursor < 0) {
        if (current.visible.length === 0) return;
        event.preventDefault();
        scrollToCursor.current = true;
        setCursor(0);
        return;
      }
      const index = current.cursor;
      const row = current.visible[index];
      if (!row || inboxScoreTarget(current.scoreByUrl.get(row.job.url)).evaluated) return;
      event.preventDefault();
      if (command === "save") {
        if (!canScoreInboxJob(current.scoreByUrl.get(row.job.url))) return;
        current.save(row.job);
        scrollToCursor.current = true;
        setCursor(moveCursor(index, current.visible.length, 1));
        return;
      }
      if (command === "skip") {
        current.skip(row.job);
        scrollToCursor.current = true;
        // Only when the list will shrink. A capped list refills the slot, and no clamp runs.
        scrollThroughClamp.current = index === current.visible.length - 1 && current.orderedLength === current.visible.length;
        setCursor(cursorAfterRemoval(index, index));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const scoreable = jobsReady ? shortlist.filter((item) => canScoreInboxJob(scoreByUrl.get(item.url))) : [];
  const reviewCount = shortlist.filter((item) => scoreByUrl.get(item.url)?.needsReview).length;
  const estimate = useMemo(() => {
    if (scoreable.length === 0) return {};
    return estimateRunCost(jobs, "evaluate", scoreable.length, sections);
  }, [jobs, scoreable.length, sections]);

  const oneEstimate = useMemo(() => estimateRunCost(jobs, "evaluate", 1, sections), [jobs, sections]);

  const scoreItem = (it: ShortItem, batchId?: string) =>
    startJob({ title: t("Score · {company}", { company: inboxName(it).company }), subtitle: it.role, kind: "evaluate", input: it.url, page: "/pipeline", batchId, evaluationSections: sections });

  const scoreOne = (url: string) => {
    const it = scoreable.find((item) => item.url === url);
    if (!it) return;
    const id = scoreItem(it);
    setShortlist((items) => items.filter((item) => item.url !== url));
    if (id) router.push(`/jobs/${id}`);
  };

  const scoreShortlist = () => {
    if (scoreable.length === 0) return;
    const batchId = `shortlist-${Date.now()}`;
    for (const it of scoreable) scoreItem(it, batchId);
    const sent = new Set(scoreable.map((item) => item.url));
    setShortlist((items) => items.filter((item) => !sent.has(item.url)));
  };

  return (
    <div className={cn("mx-auto mt-4 max-w-3xl", shortlist.length > 0 && "pb-28 sm:pb-24")}>
      {writeError && <p role="alert" className="mb-3 text-sm text-red-700 dark:text-red-400">{writeError}</p>}
      {writeWarning && <p role="status" className="mb-3 text-sm text-amber-800 dark:text-amber-300">{writeWarning}</p>}
      <div hidden={inbox.length === 0}>
      {/* batch header: fresh/filtered slice by default; "See all" lifts the cap */}
      <div ref={listTopRef} className="flex items-baseline justify-between gap-3">
        <p className="text-sm font-medium text-foreground">
          {anyFacet
            ? t.n(filtered.length, "{n} match", "{n} matches")
            : capped
              ? (sortMode === "newest" ? t("Fresh — worth a look") : t("Best fits"))
              : t("All roles")}
        </p>
        <div className="flex items-center gap-3">
          <div role="group" aria-label={t("Sort inbox")} className="flex items-center gap-2 text-xs">
            <button type="button" aria-pressed={sortMode === "fit"} onClick={() => { setSortMode("fit"); setDefaultSaveFailed(false); }} className={cn("inline-flex items-center hover:text-foreground max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:justify-center", sortMode === "fit" ? "font-medium text-foreground" : "text-faint")}>{t("Best fit")}</button>
            <button type="button" aria-pressed={sortMode === "newest"} onClick={() => { setSortMode("newest"); setDefaultSaveFailed(false); }} className={cn("inline-flex items-center hover:text-foreground max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:justify-center", sortMode === "newest" ? "font-medium text-foreground" : "text-faint")}>{t("Newest")}</button>
            <span aria-hidden="true" className="text-border">|</span>
            <button
              type="button"
              disabled={sortMode === defaultSort}
              onClick={makeSortDefault}
              className="inline-flex items-center rounded-full border border-border px-2.5 py-0.5 text-faint hover:text-foreground disabled:border-transparent disabled:text-brand-text max-sm:min-h-[44px] max-sm:justify-center"
            >
              {sortMode === defaultSort ? t("✓ Default") : t("Make default")}
            </button>
            {defaultSaveFailed && <span role="status" className="text-red-700 dark:text-red-400">{t("Can’t save in this browser")}</span>}
          </div>
          {hiddenCount > 0 && (
            <button type="button" onClick={() => void restoreHidden()} disabled={restoring} aria-busy={restoring} className="text-xs text-faint transition-colors hover:text-foreground disabled:opacity-50 max-sm:min-h-[44px]">
              {restoring ? t("{n} hidden · restoring…", { n: hiddenCount }) : t("{n} hidden · restore", { n: hiddenCount })}
            </button>
          )}
        </div>
      </div>
      </div>
      {/* Filters sit between the list heading and the list: they narrow what is shown. */}
      <div hidden={inbox.length === 0} className="mt-3">
      <FacetChips
        within={within}
        setWithin={setWithin}
        sources={sources}
        toggleSource={(s) => setSources((set) => { const n = new Set(set); n.has(s) ? n.delete(s) : n.add(s); return n; })}
        seniorities={seniorities}
        toggleSeniority={(s) => setSeniorities((set) => { const n = new Set(set); n.has(s) ? n.delete(s) : n.add(s); return n; })}
        locQ={locQ}
        setLocQ={setLocQ}
        kw={kw}
        setKw={setKw}
        availSources={availSources}
        availSeniorities={availSeniorities}
        resultCount={filtered.length}
        totalCount={enriched.length - hiddenCount}
        anyActive={anyFacet}
        onClear={() => { setWithin(null); setSources(new Set()); setSeniorities(new Set()); setLocQ(""); setKw(""); }}
      />
      <p className="mt-3 text-xs text-faint max-sm:hidden">{t("j and k move. s saves. x skips. Shift+X skips the checked rows.")}</p>
      </div>
      {/* Keep recovery mounted when the last Skip refreshes to an empty inbox. */}
      <div hidden={inbox.length === 0}>
      {/* multi-select action bar */}
      {selected.size > 0 && (
        <div className="mt-2 flex items-center gap-3 rounded-lg border border-brand/30 bg-brand-soft px-3 py-2 text-sm">
          <span className="font-medium text-brand-text tabular-nums">{t("{n} selected", { n: selected.size })}</span>
          <button type="button" onClick={saveSelected} className="rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-brand-foreground max-sm:min-h-[44px]">
            {t("Save to shortlist")}
          </button>
          <button type="button" onClick={skipSelected} className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:border-brand/40 max-sm:min-h-[44px]">
            {t("Skip selected")}
          </button>
          <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-muted hover:text-foreground max-sm:min-h-[44px]">
            {t("Clear")}
          </button>
        </div>
      )}

      {visible.length > 0 ? (
        <ul className="mt-3 divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface/40">
          {visible.map((e, index) => (
            <TriageRow
              key={e.job.url}
              index={index}
              cursor={cursor === index}
              job={e.job}
              source={e.source}
              age={e.age}
              reason={e.fit?.reason ?? ""}
              seniority={e.seniority}
              eligibility={e.eligibility}
              targetSeniority={targetSeniority}
              scored={scoreByUrl.get(e.job.url)}
              postingAge={ages[e.job.url]}
              scoreState={scoreStates[e.job.url]}
              selected={selected.has(e.job.url)}
              shortlisted={isShortlisted(e.job.url)}
              onToggleSelect={() => toggleSelect(e.job.url)}
              onSave={() => save(e.job)}
              onSkip={() => skip(e.job)}
            />
          ))}
        </ul>
      ) : (
        <div className="mt-3 rounded-2xl border border-dashed border-border bg-surface/30 px-6 py-10 text-center">
          <p className="font-display text-lg">{t("No matches")}</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-muted">{t("Loosen the filters to see more of your inbox.")}</p>
        </div>
      )}

      {/* "See all N" — when the batch is capping a larger (optionally filtered) list */}
      {capped && ordered.length > BATCH && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="mt-3 inline-flex w-full items-center justify-center gap-1 rounded-xl border border-border bg-surface/40 py-2.5 text-sm font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]"
        >
          {anyFacet ? t("See all {n} matches →", { n: ordered.length }) : t("See all {n} in inbox →", { n: ordered.length })}
        </button>
      )}

      {/* empty-shortlist guidance (only once there's nothing saved) */}
      {shortlist.length === 0 && (
        <p className="mt-4 text-center text-xs text-faint">{t("Save roles worth a look, then score them together — one token spend.")}</p>
      )}
      </div>
      <LinkedInPaste />

      {/* undo toast (sits above the tray) */}
      {undo && (
        <div className={cn("fixed inset-x-0 z-40 flex justify-center px-4", shortlist.length > 0 ? "bottom-24 sm:bottom-24" : "bottom-20 sm:bottom-6")}>
          <div className="inline-flex max-w-full flex-wrap items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-2 text-sm shadow-lg">
            <div className="min-w-0 flex-1 break-words">
              <span className="text-muted" role="status">{undo.label}</span>
              {undo.error && <p role="alert" className="text-red-700 dark:text-red-400">{undo.error}</p>}
            </div>
            <button type="button" onClick={() => void handleUndo(undo)} disabled={undo.busy} aria-busy={Boolean(undo.busy)} className="inline-flex shrink-0 items-center gap-1 font-medium text-brand-text disabled:opacity-50 max-sm:min-h-[44px]">
              <Undo2 className="size-3.5" /> {undo.busy ? t("Undoing…") : undo.error ? t("Retry undo") : t("Undo")}
            </button>
          </div>
        </div>
      )}

      <ShortlistTray
        items={shortlist}
        scoreCount={scoreable.length}
        reviewCount={reviewCount}
        sections={sections}
        onSectionsChange={setSections}
        estimate={estimate}
        oneEstimate={oneEstimate}
        scoreableUrls={new Set(scoreable.map((item) => item.url))}
        scoreByUrl={scoreByUrl}
        hasCli={hasCli}
        onRemove={(url) => setShortlist((s) => s.filter((x) => x.url !== url))}
        onClear={() => setShortlist([])}
        onScore={scoreShortlist}
        onScoreOne={scoreOne}
      />
    </div>
  );
}
