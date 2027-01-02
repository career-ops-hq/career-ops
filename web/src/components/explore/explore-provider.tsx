"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  DEFAULT_FILTERS,
  ATS_LABEL,
  filtersToParams,
  aiToParams,
  isBroadSearch,
  parseExplorePatch,
  type AtsSource,
  type DiscoverySource,
  type EmployerScanOutcome,
  type DiscoveredOffer,
  type ExploreFilters,
  type ExploreMode,
  type ScanEvent,
} from "@/lib/explore";
import { CHINA_PRESET, EMPLOYER_LABEL, employerRequest } from "@/lib/employer-preset.mjs";
import { makeAiStreamParser, type AiTraceChunk } from "@/lib/explore-ai";
import { MAX_OFFER_LIMIT } from "@/lib/whats-new.mjs";
import { isAbortError, isScannerMissing } from "@/lib/explore-error.mjs";
import { postNdjsonXhr } from "@/lib/post-ndjson-xhr.mjs";
import { settledExploreUrl } from "@/lib/explore-url.mjs";
import { createRunOwner } from "@/lib/explore-run.mjs";
import { durabilityNotice, holdSkipChain, queueInboxSkip, reconcileSkipped } from "@/lib/inbox-skip-client.mjs";
import { intlLocale, type T, type Vars } from "@/lib/i18n";

export type ExploreMsg =
  | { kind: "t"; key: string; vars?: Vars; formatCount?: boolean }
  | { kind: "n"; count: number; one: string; other: string }
  | { kind: "raw"; text: string };

function msg(key: string, vars?: Vars, formatCount?: boolean): ExploreMsg {
  return { kind: "t", key, vars, formatCount };
}

function msgN(count: number, one: string, other: string): ExploreMsg {
  return { kind: "n", count, one, other };
}

function rawMsg(text: string): ExploreMsg | null {
  return text ? { kind: "raw", text } : null;
}

export function renderExploreMsg(t: T, m: ExploreMsg | null | undefined): string {
  if (!m) return "";
  if (m.kind === "raw") return m.text;
  if (m.kind === "n") return t.n(m.count, m.one, m.other);
  const vars =
    m.formatCount && typeof m.vars?.n === "number"
      ? { ...m.vars, n: m.vars.n.toLocaleString(intlLocale(t.locale)) }
      : m.vars;
  return t(m.key, vars);
}

function isExploreMsg(v: unknown): v is ExploreMsg {
  if (!v || typeof v !== "object") return false;
  const kind = (v as { kind?: unknown }).kind;
  return kind === "t" || kind === "n" || kind === "raw";
}

export type Phase =
  | "idle"
  | "casting"
  | "scanning"
  | "revealing"
  | "results"
  | "empty-current"
  | "empty-loose"
  | "failed"
  | "degraded" // scan completed but searched nothing (transient fetch/rate-limit) — not "all caught up"
  | "hunting" // AI search streaming
  | "blocked"; // AI search needs a CLI
export type AiCost = { searches: number; candidates: number; fetches: number };
export type SourceState = {
  state: "queued" | "active" | "swept" | "noisy";
  companies?: number;
  done?: number;
  total?: number;
  matches?: number;
  unreachable?: number;
};

/** A pipeline row a Skip closed: its URL spelling, the line the Skip wrote in
 *  pipeline.md, which of identical rows it is (`at`, 0-based) and how many
 *  identical rows there were then (`of`). The undo names all of them, so it
 *  reopens that row — leaves a second, already checked row with the same URL (or
 *  the same text) as it was — and refuses the handle when the twin count moved
 *  (the ordinal would point elsewhere). */
export type SkipRow = { url: string; row: string; at: number; of?: number };

/** What one Explore Skip did, for the notice that offers "Move to Inbox".
 *  `rows` are the pipeline rows the click closed — a posting can have several
 *  spellings — and is empty when every row was already closed (nothing to
 *  reopen). */
export type SkipNotice = {
  /** Identifies this notice: a later Skip for the same posting installs a new
   *  id, so an undo still in flight cannot clear or replace that notice. */
  id: number;
  url: string;
  company: string;
  title: string;
  rows: SkipRow[];
  busy?: boolean;
  error?: string;
  /** The row reopened but the pipeline file could not be synced to disk: the
   *  undo stands, and this sentence says what to check. */
  warning?: string;
};

type ExploreCtx = {
  filters: ExploreFilters;
  setFilters: (f: ExploreFilters) => void;
  /** Set filters from a seed/URL only if the user/assistant hasn't touched them
   *  yet — so a fresh page mount can't clobber assistant-set filters. */
  initFilters: (f: ExploreFilters) => void;
  phase: Phase;
  running: boolean;
  offers: DiscoveredOffer[];
  sources: Partial<Record<DiscoverySource, SourceState>>;
  matchCount: number;
  companiesScanned: number;
  companiesAvailable: number;
  capHit: boolean;
  droppedNoDate: number;
  status: ExploreMsg | null;
  employerOutcome: EmployerScanOutcome | null;
  partial: boolean;
  error: ExploreMsg | null;
  /** The failure was the structured "scanner absent from this checkout" 400,
   *  not a runtime scan error, so it drives the "full toolkit" panel over a retry. */
  scannerMissing: boolean;
  added: Set<string>;
  adding: Set<string>;
  discover: () => Promise<void>;
  /** Load the SUPPLY-loop offers Today's "Fresh matches this week" already
   *  fetched from /api/whats-new, straight into the results phase — no scan. */
  loadFresh: () => Promise<void>;
  addToPipeline: (offers: DiscoveredOffer[]) => Promise<number>;
  /** Roles ruled out from Explore: their cards leave the list. */
  skipped: Set<string>;
  skipping: Set<string>;
  /** The last Skip, kept so the notice can offer "Move to Inbox". */
  skipNotice: SkipNotice | null;
  skipOffer: (offer: DiscoveredOffer) => Promise<boolean>;
  undoSkip: () => Promise<void>;
  dismissSkipNotice: () => void;
  applyPatch: (raw: Record<string, unknown>, opts?: { merge?: boolean; run?: boolean }) => void;
  reset: () => void;
  // ── AI search (modes/discover.md) ──
  mode: ExploreMode;
  setMode: (m: ExploreMode) => void;
  aiIntent: string;
  setAiIntent: (s: string) => void;
  discoverAI: () => Promise<void>;
  aiTrace: AiTraceChunk[];
  aiCost: AiCost;
};

const Ctx = createContext<ExploreCtx | null>(null);
export function useExplore(): ExploreCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useExplore must be used within <ExploreProvider>");
  return c;
}

// Explore results are expensive (a scan walks the ATS network; an AI search spends
// tokens). Persist the SETTLED result set per-tab so a reload or a mode toggle never
// throws the work away (disc#5 — "came back to explore, work is lost").
const RESULTS_KEY = "career-ops:explore-results";
type ResultSnapshot = {
  v: number;
  mode: ExploreMode;
  phase: Phase;
  offers: DiscoveredOffer[];
  matchCount: number;
  companiesScanned: number;
  companiesAvailable: number;
  capHit: boolean;
  droppedNoDate: number;
  sources: Partial<Record<DiscoverySource, SourceState>>;
  partial: boolean;
  status: ExploreMsg | string | null;
  error: ExploreMsg | string | null;
  scannerMissing: boolean;
  added: string[];
  skipped?: string[];
  aiTrace: AiTraceChunk[];
  aiCost: AiCost;
  aiIntent: string;
};

// The shareable search URL. Only ever called after a run has settled: writing
// it mid-run is what cut Discover short. A long scan can outlive the visit to
// /explore (the provider lives in the app shell), so it is skipped elsewhere.
function writeSearchUrl(qs: string) {
  if (typeof window === "undefined") return;
  const url = settledExploreUrl(window.location.pathname, qs);
  if (url) window.history.replaceState(null, "", url);
}

export function ExploreProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [employerOutcome, setEmployerOutcome] = useState<EmployerScanOutcome | null>(null);
  const [filters, setFiltersState] = useState<ExploreFilters>({ ...DEFAULT_FILTERS, ats: [...DEFAULT_FILTERS.ats] });
  const touched = useRef(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [offers, setOffers] = useState<DiscoveredOffer[]>([]);
  const [sources, setSources] = useState<Partial<Record<DiscoverySource, SourceState>>>({});
  const [matchCount, setMatchCount] = useState(0);
  const [companiesScanned, setCompaniesScanned] = useState(0);
  // Authoritative scan-health signals (scanner --json mode, #1199): tell a capped /
  // degraded scan from a genuinely empty one, and power a "scanned X of Y" banner.
  const [companiesAvailable, setCompaniesAvailable] = useState(0);
  const [capHit, setCapHit] = useState(false);
  const [droppedNoDate, setDroppedNoDate] = useState(0);
  const [status, setStatus] = useState<ExploreMsg | null>(null);
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState<ExploreMsg | null>(null);
  const [scannerMissing, setScannerMissing] = useState(false);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<Set<string>>(new Set());
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [skipping, setSkipping] = useState<Set<string>>(new Set());
  const [skipNotice, setSkipNotice] = useState<SkipNotice | null>(null);
  // Serialize the undo for one posting the way the Inbox does.
  const skipChains = useRef(new Map<string, Promise<void>>());
  const skipNoticeSeq = useRef(0);
  // The Skip that installed the notice now shown for a posting. "Move to Inbox"
  // only restores the card whose Skip is still that one — a later Skip for the
  // same posting keeps its own notice and its own hidden card.
  const skipNoticeByUrl = useRef(new Map<string, number>());
  const [mode, setModeState] = useState<ExploreMode>("scan");
  const [aiIntent, setAiIntent] = useState("");
  const [aiTrace, setAiTrace] = useState<AiTraceChunk[]>([]);
  const [aiCost, setAiCost] = useState<AiCost>({ searches: 0, candidates: 0, fetches: 0 });
  const runningRef = useRef(false);
  const runs = useRef(createRunOwner());
  const aiIntentRef = useRef(aiIntent);
  aiIntentRef.current = aiIntent;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const setFilters = useCallback((f: ExploreFilters) => {
    touched.current = true;
    filtersRef.current = f;
    setFiltersState(f);
  }, []);
  const initFilters = useCallback((f: ExploreFilters) => {
    if (touched.current) return;
    filtersRef.current = f;
    setFiltersState(f);
  }, []);

  const discover = useCallback(async () => {
    if (runningRef.current) return;
    const f = filtersRef.current;
    if (f.preset === CHINA_PRESET && !f.employers?.length) return;
    const employer = f.preset === CHINA_PRESET;
    if (employer) {
      try { sessionStorage.removeItem(RESULTS_KEY); } catch { /* unavailable */ }
    }
    const run = runs.current.start();
    runningRef.current = true;
    setPhase("casting");
    setEmployerOutcome(null);
    setOffers([]);
    setMatchCount(0);
    setCompaniesScanned(0);
    setCompaniesAvailable(0);
    setCapHit(false);
    setDroppedNoDate(0);
    setPartial(false);
    setError(null);
    setScannerMissing(false);
    setStatus(msg("Casting the net across the ATS network…"));
    const init: Partial<Record<DiscoverySource, SourceState>> = {};
    for (const a of employer ? f.employers ?? [] : f.ats) init[a] = { state: "queued" };
    setSources(init);
    // Do not write the filter URL here. Next.js patches history.replaceState and
    // treats it as a navigation, which aborts this fetch — Discover flashed
    // empty and returned to the form. It is written once the run has settled.

    const acc: DiscoveredOffer[] = [];
    let sawError: ExploreMsg | null = null;
    let sawErrorText = "";
    let aborted = false;
    let sawScannerMissing = false; // the structured 400 (data-only checkout), not a runtime scan error
    let companiesScannedAcc = 0; // 0 at the end = the directories never downloaded → degraded, not empty
    let capHitAcc = false; // scan was capped (only a slice of the universe searched)
    let datasetIssueAcc = false; // some ATS dataset was stale/empty/unreachable
    let employerResult: EmployerScanOutcome | null = null;
    let droppedNoDateAcc = 0; // postings dropped for lacking a publish date
    const handleEvent = (raw: object) => {
      if (!runs.current.owns(run)) return;
      const ev = raw as ScanEvent;
      switch (ev.kind) {
        case "atsStart":
          setPhase("scanning");
          setStatus(msg("Walking {ats} — {n} companies", { ats: ATS_LABEL[ev.ats as AtsSource] ?? ev.ats, n: ev.companies }, true));
          setSources((s) => ({ ...s, [ev.ats]: { ...s[ev.ats as AtsSource], state: "active", companies: ev.companies } }));
          break;
        case "progress":
          setMatchCount((m) => Math.max(m, ev.matches));
          setSources((s) => ({ ...s, [ev.ats]: { ...s[ev.ats as AtsSource], state: "active", done: ev.scanned, total: ev.total } }));
          break;
        case "atsDone":
          setSources((s) => ({ ...s, [ev.ats]: { ...s[ev.ats as AtsSource], state: ev.unreachable > 0 ? "noisy" : "swept", unreachable: ev.unreachable } }));
          break;
        case "offer":
          acc.push(ev.offer);
          setOffers((o) => [...o, ev.offer]);
          setMatchCount((m) => Math.max(m, acc.length));
          break;
        case "done":
          if (Array.isArray(ev.offers)) {
            for (const o of ev.offers) {
              if (!o?.url || acc.some((a) => a.url === o.url)) continue;
              acc.push(o);
            }
            setOffers([...acc]);
          }
          break;
        case "summary": {
          if (ev.employerOutcome) { employerResult = ev.employerOutcome; setEmployerOutcome(ev.employerOutcome); }
          companiesScannedAcc = ev.companiesScanned;
          setCompaniesScanned(ev.companiesScanned);
          if (typeof ev.companiesAvailable === "number") setCompaniesAvailable(ev.companiesAvailable);
          if (ev.capHit) {
            capHitAcc = true;
            setCapHit(true);
          }
          const datasetIssue =
            (ev.datasetStatus ? Object.values(ev.datasetStatus).some((s) => s !== "ok") : false) ||
            (ev.incomplete?.length ?? 0) > 0;
          if (datasetIssue) datasetIssueAcc = true;
          if (typeof ev.postingsDroppedNoDate === "number" && ev.postingsDroppedNoDate > 0) {
            droppedNoDateAcc = ev.postingsDroppedNoDate;
            setDroppedNoDate(ev.postingsDroppedNoDate);
          }
          if (ev.unreachable > 0 || datasetIssue) setPartial(true);
          break;
        }
        case "error":
          sawErrorText = ev.message;
          sawError = rawMsg(ev.message);
          break;
        default:
          break;
      }
    };

    try {
      // Next.js patches window.fetch and aborts it on any router/history update.
      // Discover died in ~100ms with a silent AbortError. XMLHttpRequest is not patched.
      const { status: httpStatus, errorBody } = await postNdjsonXhr("/api/explore", employer ? employerRequest(f) : f, handleEvent);
      if (httpStatus >= 400) {
        sawScannerMissing = isScannerMissing(errorBody);
        const bodyMsg =
          errorBody && typeof errorBody === "object" && "error" in errorBody ? errorBody.error : null;
        if (typeof bodyMsg === "string" && bodyMsg) {
          sawErrorText = bodyMsg;
          sawError = rawMsg(bodyMsg);
        } else {
          sawError = sawScannerMissing
            ? msg("The scanner isn't available.")
            : msg("Discovery failed ({status}).", { status: httpStatus });
        }
      }
    } catch (e) {
      aborted = isAbortError(e);
      if (aborted) {
        sawError = msg("Discover was interrupted before it finished. Run it again.");
      } else if (e instanceof Error) {
        sawErrorText = e.message;
        sawError = rawMsg(e.message);
      } else {
        sawError = msg("stream error");
      }
    }

    // The run has settled, so the URL can carry the search again (shareable, and
    // a reload no longer replays an onboarding ?run=1).
    if (!runs.current.owns(run)) return;
    writeSearchUrl(filtersToParams(f));

    if (employer) {
      runningRef.current = false;
      // A missing terminal summary is interruption, even with zero results.
      const outcome: EmployerScanOutcome = employerResult ?? { state: acc.length ? "partial" : "failed", message: `Incomplete scan — ${(f.employers ?? []).map(id => EMPLOYER_LABEL[id]).join(", ")}: ${sawErrorText || "source stream ended before completion"}.` };
      setEmployerOutcome(outcome);
      setStatus(null);
      setPartial(outcome.state !== "complete");
      setMatchCount(acc.length);
      setError(null);
      setPhase(acc.length ? "results" : outcome.state === "failed" ? "failed" : outcome.state === "partial" ? "degraded" : "empty-loose");
      return;
    }

    // Mark any still-active sources as swept (stream ended).
    setSources((s) => {
      const next = { ...s };
      for (const k of Object.keys(next) as AtsSource[]) if (next[k]?.state === "active" || next[k]?.state === "queued") next[k] = { ...next[k]!, state: "swept" };
      return next;
    });

    runningRef.current = false;
    if (acc.length > 0) {
      // A scan that ended in an error still keeps what it found (a legacy scan
      // stopped at the deadline, or every --json source stopped): mark it partial
      // and keep the reason, which ResultsList shows beside the results.
      if (sawError) {
        setPartial(true);
        setError(sawError);
      }
      setMatchCount(acc.length);
      setPhase("revealing");
      setStatus(msgN(acc.length, "{n} fresh role found — free.", "{n} fresh roles found — free."));
      window.setTimeout(() => {
        if (runs.current.owns(run)) setPhase("results");
      }, 850);
    } else if (sawError) {
      setError(sawError);
      setScannerMissing(sawScannerMissing);
      setPhase("failed");
    } else if (capHitAcc || datasetIssueAcc || droppedNoDateAcc > 0 || companiesScannedAcc === 0) {
      // Maintainer's RULE (#1199): it is NOT "all caught up" if the scan was capped,
      // a dataset was stale/unreachable, postings were dropped for missing a date, OR
      // nothing was searched at all (legacy 0-companies fallback when --json is absent).
      // Truly-empty is only when live datasets were fully searched and found nothing.
      setPhase("degraded");
    } else {
      setPhase(isBroadSearch(f) ? "empty-current" : "empty-loose");
    }
  }, []);

  // Today's "See all N" link (#84) routes here with ?view=fresh instead of leaving
  // the user on a bare config form. Re-fetch the same free, zero-token /api/whats-new
  // history the dashboard already reads and drop it straight into the results phase
  // — no scan, so it never touches sources/companiesScanned like discover() does.
  const loadFresh = useCallback(async () => {
    if (runningRef.current) return;
    const run = runs.current.start();
    runningRef.current = true;
    setPhase("casting");
    setStatus(msg("Loading fresh matches…"));
    setEmployerOutcome(null);
    setOffers([]);
    setMatchCount(0);
    setCompaniesScanned(0);
    setCompaniesAvailable(0);
    setCapHit(false);
    setDroppedNoDate(0);
    setPartial(false);
    setSources({});
    setError(null);
    try {
      // A finite ceiling, not `all`: explorer-view renders every offer it gets,
      // so an unbounded list would be an unbounded DOM. `count` below stays the
      // complete total, which is what the header actually reports.
      const r = await fetch(`/api/whats-new?limit=${MAX_OFFER_LIMIT}`);
      if (!runs.current.owns(run)) return;
      if (!r.ok) {
        setError(msg("Couldn't load fresh matches ({status}).", { status: r.status }));
        setPhase("failed");
        return;
      }
      const d = await r.json().catch(() => null);
      if (!runs.current.owns(run)) return;
      if (!d || !Array.isArray(d.offers)) {
        setError(msg("Couldn't load fresh matches — unexpected response."));
        setPhase("failed");
        return;
      }
      const list: DiscoveredOffer[] = d.offers;
      setOffers(list);
      const count = Number(d.count);
      setMatchCount(Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : list.length);
      setPhase(list.length > 0 ? "results" : "empty-current");
    } catch (e) {
      if (!runs.current.owns(run)) return;
      setError(e instanceof Error ? rawMsg(e.message) : msg("Couldn't load fresh matches."));
      setPhase("failed");
    } finally {
      if (runs.current.owns(run)) runningRef.current = false;
    }
  }, []);

  const addToPipeline = useCallback(async (list: DiscoveredOffer[]) => {
    const fresh = list.filter((o) => !added.has(o.url));
    if (fresh.length === 0) return 0;
    setAdding((s) => new Set([...s, ...fresh.map((o) => o.url)]));
    try {
      const r = await fetch("/api/explore/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ offers: fresh }),
      });
      const d = (await r.json()) as { added?: number; error?: string; historyError?: string };
      if (d.error || !r.ok) {
        setError(d.error ? rawMsg(d.error) : msg("Couldn't add roles to Inbox ({status}).", { status: r.status }));
        return 0;
      }
      setError(d.historyError ? msg("The scan history could not be updated.") : null);
      // A posting the core's dedup skipped is already in the pipeline, so the
      // card is marked either way; only a real write needs a refresh.
      setAdded((s) => new Set([...s, ...fresh.map((o) => o.url)]));
      if (d.added && d.added > 0) {
        // The new inbox rows were written server-side. Invalidate the Next router
        // cache so the (server-rendered) Pipeline view shows them instead of a stale
        // snapshot, and ping live listeners (today's dashboard, pipeline provider) —
        // otherwise the user adds a job, opens Pipeline, and sees it empty (disc#5).
        router.refresh();
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("co-job-done", { detail: { kind: "explore-add" } }));
        }
      }
      return d.added ?? 0;
    } catch {
      return 0;
    } finally {
      setAdding((s) => {
        const next = new Set(s);
        for (const o of fresh) next.delete(o.url);
        return next;
      });
    }
  }, [added, router]);

  // "Skip" is the third answer to a discovered role: it leaves the results and
  // its pipeline row closes, so later scans leave it out. Only the click writes.
  const skipOffer = useCallback(async (offer: DiscoveredOffer) => {
    if (skipped.has(offer.url) || skipping.has(offer.url)) return false;
    setSkipping((s) => new Set([...s, offer.url]));
    try {
      // Queued on the posting's own chain, the one undoSkip writes through
      // (queueInboxSkip): a Skip clicked while a "Move to Inbox" retry for the
      // same posting is still in flight waits for it, so the row and the
      // hidden card end up agreeing on whichever came last instead of racing.
      const queued = (skipChains.current.get(offer.url) ?? Promise.resolve()).then(async () => {
        const response = await fetch("/api/explore/skip", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ offers: [offer] }),
        });
        const body = (await response.json().catch(() => null)) as
          { skipped?: number; rows?: unknown; error?: string; code?: string } | null;
        return { response, body };
      });
      // The chain holds a settled tail so one failure does not poison the next
      // write for this posting; the caller still awaits the original result.
      const tail = queued.then(() => {}, () => {});
      skipChains.current.set(offer.url, tail);
      void tail.then(() => { if (skipChains.current.get(offer.url) === tail) skipChains.current.delete(offer.url); });
      const { response: r, body: d } = await queued;
      // Every row the skip changed, so Move to Inbox reopens all of them —
      // each by its URL and the line the skip wrote, so an already checked row
      // with the same URL is left alone. A failed skip can still carry rows:
      // those an earlier target closed before the failure.
      const rows: SkipRow[] = Array.isArray(d?.rows)
        ? (d.rows as unknown[]).flatMap((raw) => {
            const row = raw as Partial<SkipRow> | null;
            if (!row || typeof row.url !== "string" || typeof row.row !== "string" || row.row === "") return [];
            if (!Number.isInteger(row.at) || (row.at as number) < 0) return [];
            const at = row.at as number;
            // `of` is passed on only when the Skip reported it: a made-up count
            // would refuse a good handle as stale.
            const of = Number.isInteger(row.of) && (row.of as number) > at ? (row.of as number) : undefined;
            return [{ url: row.url, row: row.row, at, ...(of === undefined ? {} : { of }) }];
          })
        : [];
      if (!d || d.error || !r.ok) {
        setError(d?.code === "busy"
          ? msg("Your pipeline file is being updated. Try Skip again in a moment.")
          : d?.error ? rawMsg(d.error) : msg("Couldn't skip this role ({status}).", { status: r.status }));
        if (rows.length > 0) {
          // Something was closed: the card leaves the list and the notice
          // offers to reopen what did close.
          const noticeId = (skipNoticeSeq.current += 1);
          skipNoticeByUrl.current.set(offer.url, noticeId);
          setSkipped((s) => new Set([...s, offer.url]));
          setSkipNotice({ id: noticeId, url: offer.url, company: offer.company, title: offer.title, rows });
          router.refresh();
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("co-job-done", { detail: { kind: "explore-skip" } }));
          }
        }
        return false;
      }
      if (!d.skipped) return false;
      setError(null);
      const noticeId = (skipNoticeSeq.current += 1);
      skipNoticeByUrl.current.set(offer.url, noticeId);
      setSkipped((s) => new Set([...s, offer.url]));
      setSkipNotice({ id: noticeId, url: offer.url, company: offer.company, title: offer.title, rows });
      // The closed row leaves the Inbox and the pipeline counts: refresh the
      // server-rendered views the way an Add does.
      router.refresh();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("co-job-done", { detail: { kind: "explore-skip" } }));
      }
      return true;
    } catch {
      setError(msg("Couldn't skip this role."));
      return false;
    } finally {
      setSkipping((s) => {
        const next = new Set(s);
        next.delete(offer.url);
        return next;
      });
    }
  }, [router, skipped, skipping]);

  // "Move to Inbox" reopens every row this click closed, the same undo the Inbox
  // Skip offers — its own API through the Inbox's own client (done:false). A
  // row that fails stays in `rows` so the button can retry just that one, and
  // the notice is cleared only when it still belongs to this undo.
  const undoSkip = useCallback(async () => {
    const notice = skipNotice;
    if (!notice || notice.rows.length === 0 || notice.busy) return;
    setSkipNotice({ ...notice, busy: true, error: undefined });
    const pending = [...notice.rows];
    let reopened = 0;
    // Hold the posting's chain for the whole undo — every row request and the
    // state that follows it — so a Skip clicked between two row requests waits
    // instead of closing a row this undo would then reopen. The requests go
    // through a map of their own: one queued on the held chain would wait for
    // the undo that is issuing it.
    const { release, ready } = holdSkipChain(skipChains.current, notice.url);
    const inner = new Map<string, Promise<void>>();
    const refresh = () => {
      router.refresh();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("co-job-done", { detail: { kind: "explore-skip" } }));
      }
    };
    // Only the Skip this undo belongs to may bring the card back: a newer Skip
    // for the same posting owns `skipped` now, and its card stays hidden.
    const showCard = () => {
      if (skipNoticeByUrl.current.get(notice.url) !== notice.id) return;
      skipNoticeByUrl.current.delete(notice.url);
      setSkipped((s) => {
        const next = new Set(s);
        next.delete(notice.url);
        return next;
      });
    };
    // A row that reopened in the file but could not be synced to disk is still
    // reopened: the undo stands, and the sentence travels with the notice
    // instead of the notice claiming a clean success. A retry starts from the
    // warning the notice already carries, so a later clean row cannot erase it.
    let warning = notice.warning ?? "";
    try {
      // A Skip queued for this posting before the hold finishes first: it may
      // close a row this undo is about to reopen.
      await ready;
      // A newer Skip for this posting installed a notice of its own while this
      // undo waited: it owns the card and its own rows, so this undo must not
      // write the stale row back open. A partial-undo retry still runs, since
      // its own showCard() already cleared this entry.
      const owner = skipNoticeByUrl.current.get(notice.url);
      if (owner !== undefined && owner !== notice.id) return;
      while (pending.length > 0) {
        const unsynced = await queueInboxSkip(inner, pending[0].url, false, undefined, {
          row: pending[0].row,
          at: pending[0].at,
          of: pending[0].of,
        });
        if (!warning && unsynced) warning = durabilityNotice(unsynced);
        pending.shift();
        reopened += 1;
      }
      showCard();
      // Every row is back, so the button has nothing left to ask; the warning,
      // when there is one, keeps the notice on screen.
      const kept = warning;
      setSkipNotice((current) => {
        if (!current || current.id !== notice.id) return current;
        return kept ? { ...notice, rows: [], busy: false, warning: kept } : null;
      });
      refresh();
    } catch (e) {
      const error = e instanceof Error ? e.message : "Could not undo this skip. Please try again.";
      setSkipNotice((current) => (current && current.id === notice.id
        ? { ...notice, rows: pending, busy: false, error, warning: warning || undefined }
        : current));
      // Rows before the failure did reopen: the posting is back, so its card
      // returns to the list, and the Inbox and pipeline counts hear about the
      // reopened rows — the rest stay in the notice for the retry.
      if (reopened > 0) {
        showCard();
        refresh();
      }
    } finally {
      release();
    }
  }, [router, skipNotice]);

  const dismissSkipNotice = useCallback(() => setSkipNotice(null), []);

  const applyPatch = useCallback((raw: Record<string, unknown>, opts?: { merge?: boolean; run?: boolean }) => {
    const next = parseExplorePatch(raw, filtersRef.current, opts?.merge ?? false);
    setFilters(next);
    filtersRef.current = next;
    if (opts?.run) void discover();
  }, [discover]);

  const reset = useCallback(() => {
    runs.current.invalidate();
    runningRef.current = false;
    setPhase("idle");
    setEmployerOutcome(null);
    setOffers([]);
    setSources({});
    setMatchCount(0);
    setCompaniesScanned(0);
    setStatus(null);
    setPartial(false);
    setError(null);
    setScannerMissing(false);
    setAiTrace([]);
    setAiCost({ searches: 0, candidates: 0, fetches: 0 });
    try {
      sessionStorage.removeItem(RESULTS_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  // AI search — orchestrate modes/discover.md via the user's CLI, streamed.
  const discoverAI = useCallback(async () => {
    if (runningRef.current) return;
    const intent = aiIntentRef.current.trim();
    if (!intent) return;
    let cliId: string | null = null;
    try {
      cliId = JSON.parse(localStorage.getItem("career-ops:config") || "{}").cliId || null;
    } catch {
      cliId = null;
    }
    if (!cliId) {
      setPhase("blocked");
      return;
    }
    const run = runs.current.start();
    runningRef.current = true;
    setPhase("casting");
    setEmployerOutcome(null);
    setOffers([]);
    setMatchCount(0);
    setAiTrace([]);
    setAiCost({ searches: 0, candidates: 0, fetches: 0 });
    setError(null);
    setScannerMissing(false);
    setStatus(msg("Casting across the open web…"));
    // Same as the scan path: do not replaceState while /api/explore/ai is in
    // flight. The URL is written once the hunt has settled.

    // Offers the user already has (scan history, inbox) are dropped by
    // /api/explore/ai itself, so the parser only dedups within this run.
    const parser = makeAiStreamParser();

    const acc: DiscoveredOffer[] = [];
    let sawError: ExploreMsg | null = null;
    let aborted = false;
    let sawScannerMissing = false; // the structured 400 (capability absent from this checkout), not a runtime error
    const handle = (chunks: AiTraceChunk[]) => {
      if (!runs.current.owns(run)) return;
      for (const ch of chunks) {
        if (ch.kind === "offer") {
          acc.push(ch.offer);
          setOffers((o) => [...o, ch.offer]);
          setMatchCount(acc.length);
          setAiCost((c) => ({ ...c, candidates: acc.length }));
          setPhase("hunting");
        } else {
          setAiTrace((t) => [...t, ch]);
          if (ch.kind === "narration") {
            const s = (ch.text.match(/\bsearch(ing|ed)?\b/gi) || []).length;
            const f = (ch.text.match(/\bfetch(ing|ed)?\b/gi) || []).length;
            if (s || f) setAiCost((c) => ({ ...c, searches: c.searches + s, fetches: c.fetches + f }));
            setPhase((p) => (p === "casting" ? "hunting" : p));
          }
        }
      }
    };

    try {
      const r = await fetch("/api/explore/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: intent, cliId }),
      });
      if (r.status === 404) {
        if (!runs.current.owns(run)) return;
        writeSearchUrl(aiToParams(intent));
        runningRef.current = false;
        setPhase("blocked");
        return;
      }
      // Same rule as the scan path, and this is the call site the status-based
      // check actually broke: /api/explore/ai returns three different 400s
      // (malformed JSON, missing parameters, MODE_MISSING), and all three were
      // reported as "this checkout has no scanner". MODE_MISSING carries its own
      // copy about AI search, which the scanner panel overwrote.
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        sawScannerMissing = isScannerMissing(d);
        sawError = d.error
          ? rawMsg(String(d.error))
          : sawScannerMissing
            ? msg("AI search isn't available.")
            : msg("AI search failed ({status}).", { status: r.status });
      } else if (!r.body) {
        sawError = msg("No response stream.");
      } else {
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          handle(parser.feed(dec.decode(value, { stream: true })));
        }
        handle(parser.flush());
      }
    } catch (e) {
      aborted = isAbortError(e);
      if (!aborted) sawError = e instanceof Error ? rawMsg(e.message) : msg("stream error");
    }

    if (!runs.current.owns(run)) return;
    writeSearchUrl(aiToParams(intent));
    runningRef.current = false;
    if (acc.length > 0) {
      setMatchCount(acc.length);
      setPhase("revealing");
      setStatus(msgN(acc.length, "{n} candidate found.", "{n} candidates found."));
      window.setTimeout(() => {
        if (runs.current.owns(run)) setPhase("results");
      }, 850);
    } else if (aborted) {
      setPhase("idle");
      setStatus(null);
    } else if (sawError) {
      setError(sawError);
      setScannerMissing(sawScannerMissing);
      setPhase("failed");
    } else {
      setPhase("empty-loose");
    }
  }, []);

  // Switch surface but PRESERVE the current results + filters — toggling scan↔AI must
  // not throw away a completed search (disc#5). A new search (discover/discoverAI)
  // clears + repopulates; an explicit reset() clears. Just stop any half-run.
  const setMode = useCallback((m: ExploreMode) => {
    runs.current.invalidate();
    runningRef.current = false;
    // The retired run will not publish, so a running phase would spin forever.
    setPhase((p) => {
      if (p === "revealing") return "results";
      if (p === "casting" || p === "scanning" || p === "hunting") return "idle";
      return p;
    });
    setModeState(m);
  }, []);

  // Rehydrate the last settled result set on mount (per-tab sessionStorage), unless a
  // search is already running. Done in an effect (not a useState initializer) to avoid
  // an SSR hydration mismatch.
  useEffect(() => {
    if (runningRef.current) return;
    let snap: ResultSnapshot | null = null;
    try {
      snap = JSON.parse(sessionStorage.getItem(RESULTS_KEY) || "null") as ResultSnapshot | null;
    } catch {
      snap = null;
    }
    if (!snap || snap.v !== 1 || !Array.isArray(snap.offers)) return;
    // Retire any employer snapshot created by the earlier implementation.
    if ("employerOutcome" in snap && snap.employerOutcome) {
      try { sessionStorage.removeItem(RESULTS_KEY); } catch { /* unavailable */ }
      return;
    }
    setModeState(snap.mode === "ai" ? "ai" : "scan");
    setEmployerOutcome(null);
    setOffers(snap.offers);
    setMatchCount(typeof snap.matchCount === "number" ? snap.matchCount : snap.offers.length);
    setCompaniesScanned(snap.companiesScanned ?? 0);
    setCompaniesAvailable(snap.companiesAvailable ?? 0);
    setCapHit(!!snap.capHit);
    setDroppedNoDate(snap.droppedNoDate ?? 0);
    setSources(snap.sources ?? {});
    setPartial(!!snap.partial);
    setStatus(isExploreMsg(snap.status) ? snap.status : typeof snap.status === "string" ? rawMsg(snap.status) : null);
    setError(isExploreMsg(snap.error) ? snap.error : typeof snap.error === "string" ? rawMsg(snap.error) : null);
    setScannerMissing(!!snap.scannerMissing);
    setAdded(new Set(Array.isArray(snap.added) ? snap.added : []));
    const restoredSkipped = Array.isArray(snap.skipped) ? snap.skipped.filter((u): u is string => typeof u === "string") : [];
    setSkipped(new Set(restoredSkipped));
    // A Skip marker means the posting's row is closed in the pipeline. A row
    // reopened outside Explore (the Inbox toggle, another tab, the file
    // itself) is not skipped anymore, so a restored marker is kept only while
    // the pipeline still holds that posting closed — otherwise its card stays
    // hidden and skipOffer refuses the posting for the whole tab session. The
    // answer is the core's own (posting identity, a cached-JD row resolved
    // through its frontmatter, a struck-through row closed), so the question
    // goes to /api/explore/skipped rather than being judged here. A read that
    // fails keeps nothing hidden: an unverified marker must not hide a posting
    // indefinitely.
    if (restoredSkipped.length > 0) {
      void fetch("/api/explore/skipped", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: restoredSkipped }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .then((d) => reconcileSkipped(restoredSkipped, (d as { closed?: unknown } | null)?.closed))
        .then((keep) => {
          setSkipped((current) => {
            const next = new Set(current);
            for (const url of restoredSkipped) if (!keep.has(url)) next.delete(url);
            return next.size === current.size ? current : next;
          });
        });
    }
    setAiTrace(Array.isArray(snap.aiTrace) ? snap.aiTrace : []);
    setAiCost(snap.aiCost ?? { searches: 0, candidates: 0, fetches: 0 });
    if (typeof snap.aiIntent === "string") setAiIntent(snap.aiIntent);
    // Never rehydrate INTO a running phase — no live stream backs it.
    const RUNNING = new Set<Phase>(["casting", "scanning", "revealing", "hunting"]);
    setPhase(RUNNING.has(snap.phase) ? (snap.offers.length ? "results" : "idle") : snap.phase);
  }, []);

  // Persist only SETTLED states (never mid-stream) so a reload restores a complete set.
  useEffect(() => {
    const SETTLED = new Set<Phase>(["results", "empty-current", "empty-loose", "failed", "degraded", "blocked"]);
    if (!SETTLED.has(phase)) return;
    // Employer coverage messages and results stay in memory. Do not serialize
    // them into the legacy browser snapshot, or restore an older search instead.
    if (employerOutcome) {
      try { sessionStorage.removeItem(RESULTS_KEY); } catch { /* unavailable */ }
      return;
    }
    try {
      const snap: ResultSnapshot = {
        v: 1, mode, phase, offers, matchCount, companiesScanned, companiesAvailable, capHit, droppedNoDate, sources,
        partial, status, error, scannerMissing, added: [...added], skipped: [...skipped], aiTrace, aiCost, aiIntent,
      };
      sessionStorage.setItem(RESULTS_KEY, JSON.stringify(snap));
    } catch {
      /* sessionStorage full/unavailable — non-fatal */
    }
  }, [phase, mode, offers, matchCount, companiesScanned, companiesAvailable, capHit, droppedNoDate, sources, partial, status, employerOutcome, error, scannerMissing, added, skipped, aiTrace, aiCost, aiIntent]);

  const value = useMemo(
    () => ({
      filters, setFilters, initFilters, phase,
      running: phase === "casting" || phase === "scanning" || phase === "revealing" || phase === "hunting",
      offers, sources, matchCount, companiesScanned, companiesAvailable, capHit, droppedNoDate, status, employerOutcome, partial, error, scannerMissing, added, adding,
      skipped, skipping, skipNotice, skipOffer, undoSkip, dismissSkipNotice,
      discover, loadFresh, addToPipeline, applyPatch, reset,
      mode, setMode, aiIntent, setAiIntent, discoverAI, aiTrace, aiCost,
    }),
    [filters, setFilters, initFilters, phase, offers, sources, matchCount, companiesScanned, companiesAvailable, capHit, droppedNoDate, status, employerOutcome, partial, error, scannerMissing, added, adding, skipped, skipping, skipNotice, skipOffer, undoSkip, dismissSkipNotice, discover, loadFresh, addToPipeline, applyPatch, reset, mode, setMode, aiIntent, discoverAI, aiTrace, aiCost],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
