import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadYaml } from "@/lib/core/yaml-document.mjs";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { writeTempPortals, cleanupTempPortals, readSavedBoardsSnapshot, type SavedBoardsSnapshot } from "./portals";
import { profileTargetKeywords } from "@/lib/profile-keywords.mjs";
import { getProfilePath, coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { titleFit } from "@/lib/title-fit.mjs";
import { resolveScanTimeoutMs, scanTimeoutMessage } from "./scan-timeout.mjs";
import { ATS_LABEL, ATS_SOURCES, SAVED_BOARDS_LABEL, SAVED_BOARDS_SOURCE, type AtsSource, type DiscoveredOffer, type ExploreFilters, type FitBand, type ScanEvent } from "@/lib/explore";
import { mergeScanResults, timedOutMessage } from "./scan-merge.mjs";
import { parseScanJsonStdout } from "./scan-json.mjs";
import { scannerArgs } from "./scan-args.mjs";
import { datedOffers, receiptUndatedCount, mergeSavedBoardsSummary, offersFromReceipt, runSavedBoardsScan, savedBoardsArgs, savedBoardsCoverage, savedBoardsSinceDays, scannerSourceListsOffers } from "./saved-boards.mjs";

export type { DiscoveredOffer, ScanEvent, AtsSource } from "@/lib/explore";
export { ATS_SOURCES } from "@/lib/explore";

/**
 * ACL for the discovery engine — orchestrates the REAL core scanner
 * `scan-ats-full.mjs` (reverse ATS discovery, a contract entry-point). We run it
 * with `--dry-run` so it writes NOTHING (the user reviews + chooses), point it at
 * an EPHEMERAL filter file (never the user's portals.yml), and surface its results.
 *
 * DISCOVERY IS FREE — zero LLM tokens (pure HTTP + JSON). Only evaluation costs
 * tokens, and that is triggered explicitly elsewhere.
 *
 * Two parse paths, chosen by probing the local scanner's source:
 *  • `--json` (#1199): stdout = ONE authoritative object (human progress → stderr),
 *    carrying capHit / datasetStatus / postingsDroppedNoDate so we can tell a
 *    DEGRADED scan (capped, stale/unreachable dataset, postings dropped for no date)
 *    from a genuinely EMPTY one. Preferred.
 *  • legacy: older local checkouts lack `--json`; we parse the human stdout text
 *    (convenient but not formally stable) and infer a looser summary.
 */

const OFFER_RE = /^\s*\+\s+\[([^\]]+)\]\s+(\S+)\s+\|\s+(.+)$/;
const ATS_START_RE = /⚙\s+(\S+)\s+—\s+(\d+)\s+companies/;
const PROGRESS_RE = /(\d+)\/(\d+)\s+scanned,\s+(\d+)\s+total matches/;
const ATS_DONE_RE = /done \((\d+) unreachable boards skipped\)/;
const COMPANIES_RE = /Companies scanned:\s+(\d+)/;
const UNREACHABLE_RE = /Unreachable boards:\s+(\d+)/;
const SUMMARY_RE = /New matches:\s+(\d+)/;

function firstMatch(title: string, positives: string[]): string | undefined {
  const lower = title.toLowerCase();
  for (const k of positives) if (k && lower.includes(k.toLowerCase())) return k;
  return undefined;
}

/**
 * Profile target roles for the free fit band (#3260), loaded ONCE per scan run
 * (tolerantly: missing/unreadable profile.yml just means no chips — same
 * posture as seedExploreFilters in portals.ts). Annotation only: the result
 * never feeds filtering, ordering, or the summary counts.
 */
export function loadProfileTargets(): string[] {
  try {
    const doc = loadYaml(fs.readFileSync(getProfilePath(careerOpsRoot()), "utf8"));
    return profileTargetKeywords(doc && typeof doc === "object" ? (doc as Record<string, unknown>) : null);
  } catch {
    return [];
  }
}

/** Spread-in helper: {} when there is no band (keeps `fit` truly absent rather
 *  than explicitly undefined, so the offer objects stay JSON-clean). titleFit
 *  is plain JS, so its band arrives typed as string — narrowed here to the
 *  FitBand union the offer type promises. */
function fitField(title: string, targets: string[]): { fit: { band: FitBand; score: number } } | Record<string, never> {
  const f = titleFit(title, targets);
  return f ? { fit: { band: f.band as FitBand, score: f.score } } : {};
}

function ingestJsonOffer(
  o: JsonOffer,
  currentAts: string,
  filters: ExploreFilters,
  seen: Set<string>,
  offers: DiscoveredOffer[],
  onEvent: (e: ScanEvent) => void,
  roleTargets: string[] = [],
): void {
  const url = (o.url || "").trim();
  if (!url || seen.has(url) || !o.company || !o.title) return;
  seen.add(url);
  const source = o.source || `${currentAts}-full`;
  const offer: DiscoveredOffer = {
    company: o.company,
    title: o.title,
    location: o.location || "",
    ...(o.geographyEvidence ? { geographyEvidence: o.geographyEvidence } : {}),
    postedAt: o.postedAt || "",
    ats: source.replace(/-full$/, ""),
    source,
    url,
    matchedKeyword: firstMatch(o.title, filters.positive),
    ...fitField(o.title, roleTargets),
  };
  offers.push(offer);
  onEvent({ kind: "offer", offer });
}

/** Mirrors `parseLiveOfferLine` in scan-ats-full.mjs — keep the two in sync. */
function parseLiveOfferLine(line: string): JsonOffer | null {
  const raw = line.trim();
  const start = raw.indexOf("{");
  if (start < 0) return null;
  try {
    const ev = JSON.parse(raw.slice(start)) as JsonOffer & { kind?: string };
    if (ev?.kind !== "offer") return null;
    const url = (ev.url || "").trim();
    if (!url || !ev.company || !ev.title) return null;
    return ev;
  } catch {
    return null;
  }
}

function parseOfferLine(source: string, date: string, rest: string): Omit<DiscoveredOffer, "url"> | null {
  const fields = rest.split(" | ");
  if (fields.length < 2) return null;
  const company = fields[0].trim();
  const title = fields[1].trim();
  const location = fields.slice(2).join(" | ").trim();
  if (!company || !title) return null;
  return {
    company,
    title,
    location: location === "N/A" ? "" : location,
    postedAt: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
    ats: source.replace(/-full$/, ""),
    source,
  };
}

// Does the user's LOCAL scanner support the --json contract (#1199)? Probe the
// source (cheap, no spawn) so older checkouts fall back instead of breaking on an
// unknown flag — the web is local-first, so the version is whatever they installed.
export function scannerSupportsJson(): boolean {
  try {
    const src = fs.readFileSync(rootScript("scan-ats-full"), "utf8");
    return src.includes("--json") && src.includes("capHit");
  } catch {
    return false;
  }
}

type JsonOffer = { geographyEvidence?: Record<string, unknown>; company?: string; title?: string; url?: string; location?: string | null; postedAt?: string | null; source?: string };
type ScanJson = {
  companiesAvailable?: number;
  companiesScanned?: number;
  capHit?: boolean;
  datasetStatus?: Record<string, "ok" | "stale" | "empty">;
  postingsKept?: number;
  postingsDroppedNoDate?: number;
  unreachableBoards?: number;
  stoppedEarly?: boolean;
  offers?: JsonOffer[];
};

// Scan budget (ms) from config/profile.yml `scan.timeout_seconds` — the same
// place `scan.extractor` lives. Never throws: a missing/malformed profile keeps
// the default (a broken config must not block scanning).
export function readScanTimeoutMs(): number {
  try {
    const parsed = loadYaml(fs.readFileSync(getProfilePath(careerOpsRoot()), "utf8"));
    return resolveScanTimeoutMs(parsed);
  } catch {
    return resolveScanTimeoutMs(undefined);
  }
}

type ScannerRun = {
  /** --json mode: the parsed result object, or null if the child produced none. */
  json: ScanJson | null;
  /** Killed at the deadline. */
  timedOut: boolean;
  /** Spawn/runtime failure message, when the child never produced a result. */
  failed?: string;
};

/**
 * Run ONE scan-ats-full.mjs child over `ats`, stopped after `timeoutMs`. Live
 * progress is forwarded as it arrives. Offers the child surfaces while it runs
 * (live stderr lines in --json mode, the human stdout in legacy mode) go into
 * `sink`, which every child of one run shares so no offer is emitted twice. In
 * --json mode the parsed result is returned for the caller to merge.
 */
function runScanner(
  ats: string[],
  useJson: boolean,
  filters: ExploreFilters,
  tempPortals: string,
  onEvent: (e: ScanEvent) => void,
  sink: { offers: DiscoveredOffer[]; seen: Set<string> },
  timeoutMs: number,
  roleTargets: string[],
  signal?: AbortSignal,
): Promise<ScannerRun> {
  if (signal?.aborted) return Promise.resolve({ json: null, timedOut: false });
  return new Promise((resolve) => {
    const args = [
      rootScript("scan-ats-full"),
      ...scannerArgs({ ats, json: useJson, sinceDays: filters.sinceDays, limitPerAts: filters.limitPerAts }),
    ];

    const child = spawn(process.execPath, args, {
      cwd: resolveCodeRoot(process.cwd(), process.env),
      env: { ...coreProfileEnv(careerOpsRoot()), CAREER_OPS_PORTALS: tempPortals },
      // windowsHide: see api/doctor/route.ts — a stale inherited console kills
      // every child with 0xC0000142 on Windows; never inherit one.
      windowsHide: true,
    });

    const { offers, seen } = sink;
    let currentAts: string = ats[0] || "";
    let pending: Omit<DiscoveredOffer, "url"> | null = null;
    let companiesScanned = 0;
    let unreachable = 0;
    let outBuf = "";
    let errBuf = "";
    let jsonOut = ""; // --json mode: the single stdout object accumulates here

    // A broad ATS sweep can legitimately outlast the default budget (the scanner
    // probes every company in a source, not just --limit of them). Extend it in
    // config/profile.yml via scan.timeout_seconds. If our own timer fires, remember
    // it so the caller can say so honestly (and the scanner flushes the
    // matches found so far as a partial --json result on SIGTERM).
    let timedOut = false;
    let hardKiller: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const settle = (run: ScannerRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(killer);
      clearTimeout(hardKiller);
      signal?.removeEventListener("abort", onAbort);
      resolve(run);
    };

    const stop = () => {
      if (settled || hardKiller) return;
      // Arm before kill: close can be emitted synchronously by a failed child.
      hardKiller = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* already exited */ }
        // Descendants can inherit these pipes even after the scanner is killed.
        // Release our handles rather than waiting indefinitely for their EOF.
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        finalize();
      }, 5_000);
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    };
    const onAbort = stop;
    const killer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);

    // Live progress (atsStart / progress / atsDone) — in --json mode these human
    // lines arrive on STDERR; in legacy mode on STDOUT (handled inside handleLine).
    const handleProgressLine = (line: string) => {
      const live = parseLiveOfferLine(line);
      if (live) {
        ingestJsonOffer(live, currentAts, filters, seen, offers, onEvent, roleTargets);
        return true;
      }
      const atsM = line.match(ATS_START_RE);
      if (atsM) {
        currentAts = atsM[1];
        onEvent({ kind: "atsStart", ats: atsM[1], companies: Number(atsM[2]) });
        return false;
      }
      const progM = line.match(PROGRESS_RE);
      if (progM) {
        onEvent({ kind: "progress", ats: currentAts, scanned: Number(progM[1]), total: Number(progM[2]), matches: Number(progM[3]) });
        return false;
      }
      const doneAtsM = line.match(ATS_DONE_RE);
      if (doneAtsM) {
        onEvent({ kind: "atsDone", ats: currentAts, unreachable: Number(doneAtsM[1]) });
      }
      return false;
    };

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (pending && /^https?:\/\//i.test(trimmed)) {
        const url = trimmed.split(/\s+/)[0];
        if (!seen.has(url)) {
          seen.add(url);
          const offer: DiscoveredOffer = { ...pending, url, matchedKeyword: firstMatch(pending.title, filters.positive), ...fitField(pending.title, roleTargets) };
          offers.push(offer);
          onEvent({ kind: "offer", offer });
        }
        pending = null;
        return;
      }
      if (pending) pending = null;

      const offerM = line.match(OFFER_RE);
      if (offerM) {
        pending = parseOfferLine(offerM[1], offerM[2], offerM[3]);
        return;
      }
      const atsM = line.match(ATS_START_RE);
      if (atsM) {
        currentAts = atsM[1];
        onEvent({ kind: "atsStart", ats: atsM[1], companies: Number(atsM[2]) });
        return;
      }
      const progM = line.match(PROGRESS_RE);
      if (progM) {
        onEvent({ kind: "progress", ats: currentAts, scanned: Number(progM[1]), total: Number(progM[2]), matches: Number(progM[3]) });
        return;
      }
      const doneAtsM = line.match(ATS_DONE_RE);
      if (doneAtsM) {
        onEvent({ kind: "atsDone", ats: currentAts, unreachable: Number(doneAtsM[1]) });
        return;
      }
      const compM = line.match(COMPANIES_RE);
      if (compM) {
        companiesScanned = Number(compM[1]);
        return;
      }
      const unreachM = line.match(UNREACHABLE_RE);
      if (unreachM) {
        unreachable = Number(unreachM[1]);
        return;
      }
      const sumM = line.match(SUMMARY_RE);
      if (sumM) {
        onEvent({ kind: "summary", companiesScanned, unreachable, matches: Number(sumM[1]) });
        return;
      }
    };

    child.stdout.on("data", (d: Buffer) => {
      if (settled || signal?.aborted) return;
      if (useJson) {
        jsonOut += d.toString(); // one JSON object — parsed at close
        return;
      }
      outBuf += d.toString();
      const parts = outBuf.split(/\r\n|\r|\n/);
      outBuf = parts.pop() ?? "";
      for (const p of parts) handleLine(p);
    });
    child.stderr.on("data", (d: Buffer) => {
      if (settled || signal?.aborted) return;
      errBuf += d.toString();
      const parts = errBuf.split(/\r?\n/);
      errBuf = parts.pop() ?? "";
      for (const p of parts) {
        if (!p.trim()) continue;
        if (useJson) {
          // human progress + live offer JSON live on stderr in --json mode
          if (handleProgressLine(p)) continue;
        }
        onEvent({ kind: "log", line: p.trim() });
      }
    });

    child.on("error", (e) => {
      settle({ json: null, timedOut, failed: e instanceof Error ? e.message : "scanner failed to start" });
    });
    const finalize = () => {
      if (settled) return;
      if (signal?.aborted) {
        settle({ json: null, timedOut });
        return;
      }
      if (useJson) {
        const j = parseScanJsonStdout(jsonOut) as ScanJson | null;
        settle({ json: j && Array.isArray(j.offers) ? j : null, timedOut });
        return;
      }
      if (outBuf.trim()) handleLine(outBuf);
      settle({ json: null, timedOut });
    };
    child.on("close", finalize);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

const NO_OUTPUT = "The scanner returned no readable output.";

export async function runDiscovery(filters: ExploreFilters, onEvent: (e: ScanEvent) => void, signal?: AbortSignal, policyFrom?: SavedBoardsSnapshot | null): Promise<DiscoveredOffer[]> {
  signal?.throwIfAborted();
  // With Explore's snapshot, the ATS scan runs under the same workplace policy
  // as the saved boards beside it, not a later re-read of portals.yml (#9444).
  const tempPortals = writeTempPortals(filters, policyFrom ?? undefined, { boards: false });
  const ats = (filters.ats.length ? filters.ats : [...ATS_SOURCES]).filter((a) => (ATS_SOURCES as readonly string[]).includes(a));
  const useJson = scannerSupportsJson();
  // Read once per run: every child gets the same budget, and the copy quotes it
  // exactly (a 1.5s budget must not read as 2s).
  const timeoutMs = readScanTimeoutMs();
  const deadlineSec = timeoutMs / 1000;
  const roleTargets = loadProfileTargets();
  const label = (a: string) => ATS_LABEL[a as AtsSource] ?? a;
  // One sink for the whole run: offers streamed live by any child land here
  // deduped by URL, and the final --json results below go through the same set.
  const sink = { offers: [] as DiscoveredOffer[], seen: new Set<string>() };

  try {
    if (!useJson) {
      // Older checkouts: one child, human-stdout parse. It streams offers as they
      // arrive, so the ones collected so far are returned; a deadline kill still
      // says so instead of ending silently.
      const run = await runScanner(ats, false, filters, tempPortals, onEvent, sink, timeoutMs, roleTargets, signal);
      signal?.throwIfAborted();
      if (run.failed) onEvent({ kind: "error", message: run.failed });
      else if (run.timedOut) onEvent({ kind: "error", message: scanTimeoutMessage(timeoutMs) });
      return sink.offers;
    }

    // --json: one child per source, in parallel (see scan-merge.mjs for why).
    // Dry runs write no scanner state and each source caches its own dataset
    // file, so the children don't contend.
    const runs = await Promise.all(
      ats.map((a) => runScanner([a], true, filters, tempPortals, onEvent, sink, timeoutMs, roleTargets, signal)),
    );
    signal?.throwIfAborted();

    const { offers, seen } = sink;
    const finished: ScanJson[] = [];
    runs.forEach((run, i) => {
      if (!run.json) return;
      finished.push(run.json);
      for (const o of run.json.offers ?? []) ingestJsonOffer(o, ats[i], filters, seen, offers, onEvent, roleTargets);
    });

    // A child stopped at the deadline flushes what it found so far as a partial
    // result (`stoppedEarly`), so having a result no longer means the source
    // finished: its offers and counts are kept, and it is still named as incomplete.
    const stopped = runs.map((r) => r.timedOut || r.json?.stoppedEarly === true);
    const timedOut = ats.filter((_, i) => stopped[i]);
    const incomplete = ats.filter((_, i) => !runs[i].json || stopped[i]);

    if (finished.length === 0) {
      const failed = runs.find((r) => r.failed)?.failed;
      onEvent({
        kind: "error",
        message: timedOut.length ? timedOutMessage(timedOut.map(label), deadlineSec) : failed || NO_OUTPUT,
      });
      return offers;
    }

    if (timedOut.length) {
      const message = timedOutMessage(timedOut.map(label), deadlineSec);
      // No source finished: the timeout is the outcome, as when a stopped child
      // printed nothing. Otherwise it is a note beside the sources that finished.
      onEvent(incomplete.length === ats.length ? { kind: "error", message } : { kind: "log", line: message });
    }
    onEvent({
      kind: "summary",
      ...mergeScanResults(finished, offers.length),
      ...(incomplete.length ? { incomplete } : {}),
    });
    return offers;
  } finally {
    cleanupTempPortals(tempPortals);
  }
}

/**
 * Does the local scan.mjs list its offers in the --json receipt (#9444)? web/
 * updates apart from the core, and an older scan.mjs without `added_offers`
 * would make every saved board read as empty, so its boards are left out.
 * Probed from the source like scannerSupportsJson: cheap, no spawn.
 */
export function scannerListsOffers(): boolean {
  try {
    return scannerSourceListsOffers(fs.readFileSync(rootScript("scan"), "utf8"));
  } catch {
    return false;
  }
}

type SavedBoardsRun = { offers: DiscoveredOffer[]; coverage: ReturnType<typeof savedBoardsCoverage> | null; droppedNoDate: number };

/**
 * The saved-boards source (#9444): scan.mjs in a dry run over the enabled
 * tracked_companies, with the Explore filters and the same time budget as
 * each ATS child. Never throws: a failure is reported and yields no offers.
 */
async function runSavedBoards(
  filters: ExploreFilters,
  saved: SavedBoardsSnapshot,
  onEvent: (e: ScanEvent) => void,
  signal?: AbortSignal,
): Promise<SavedBoardsRun> {
  const { boards } = saved;
  onEvent({ kind: "atsStart", ats: SAVED_BOARDS_SOURCE, companies: boards.length });
  // Fixed before the child starts, as scan-ats-full.mjs fixes its cutoff at
  // launch: a long scan must not move the window and drop postings near it.
  const cutoffMs = Date.now() - savedBoardsSinceDays(filters.sinceDays) * 86_400_000;
  let tempPortals = "";
  try {
    // The boards and the policy come from the same read of portals.yml.
    tempPortals = writeTempPortals(filters, saved);
    const timeoutMs = readScanTimeoutMs();
    const run = await runSavedBoardsScan({
      script: rootScript("scan"),
      args: savedBoardsArgs(filters.sinceDays, cutoffMs),
      cwd: resolveCodeRoot(process.cwd(), process.env),
      env: { ...coreProfileEnv(careerOpsRoot()), CAREER_OPS_PORTALS: tempPortals },
      timeoutMs,
      signal,
      onProgress: (done, total) => onEvent({ kind: "progress", ats: SAVED_BOARDS_SOURCE, scanned: done, total, matches: 0 }),
    });
    if (!run.receipt) {
      const why = run.timedOut
        ? `not finished within ${timeoutMs / 1000}s, so its results are missing. Raise scan.timeout_seconds in config/profile.yml, or leave it out of this search.`
        : run.failed || NO_OUTPUT;
      onEvent({ kind: "log", line: `${SAVED_BOARDS_LABEL}: ${why}` });
      onEvent({ kind: "atsDone", ats: SAVED_BOARDS_SOURCE, unreachable: boards.length });
      return { offers: [], coverage: null, droppedNoDate: 0 };
    }
    const roleTargets = loadProfileTargets();
    // The ATS path's date rule: no undated posting in a "Posted within" search.
    const { offers: dated, droppedNoDate } = datedOffers(
      offersFromReceipt(run.receipt, { cutoffMs }) as DiscoveredOffer[],
    );
    const offers = dated.map((o) => ({
      ...o,
      matchedKeyword: firstMatch(o.title, filters.positive),
      ...fitField(o.title, roleTargets),
    }));
    const coverage = savedBoardsCoverage(run.receipt);
    onEvent({ kind: "atsDone", ats: SAVED_BOARDS_SOURCE, unreachable: coverage.unreachable });
    // Undated postings scan.mjs dropped itself (--dated-only), plus any it let through.
    return { offers, coverage, droppedNoDate: droppedNoDate + receiptUndatedCount(run.receipt) };
  } catch (err) {
    onEvent({ kind: "log", line: `${SAVED_BOARDS_LABEL}: ${err instanceof Error ? err.message : "scan failed"}` });
    onEvent({ kind: "atsDone", ats: SAVED_BOARDS_SOURCE, unreachable: boards.length });
    return { offers: [], coverage: null, droppedNoDate: 0 };
  } finally {
    if (tempPortals) cleanupTempPortals(tempPortals);
  }
}

/**
 * Explore's free scan: the ATS network (runDiscovery) and, unless the filters
 * leave them out, the user's saved boards, side by side. Offers are emitted
 * once per URL whichever source finds them first; one summary covers both, and
 * a source that fails never takes the other's results with it.
 */
export async function runExploreDiscovery(
  filters: ExploreFilters,
  onEvent: (e: ScanEvent) => void,
  { signal, saved = filters.savedBoards === false || !scannerListsOffers() ? null : readSavedBoardsSnapshot() }: { signal?: AbortSignal; saved?: SavedBoardsSnapshot | null } = {},
): Promise<DiscoveredOffer[]> {
  if (!saved?.boards.length) return runDiscovery(filters, onEvent, signal, saved);

  const seen = new Set<string>();
  const offers: DiscoveredOffer[] = [];
  const emit = (offer: DiscoveredOffer) => {
    if (seen.has(offer.url)) return;
    seen.add(offer.url);
    offers.push(offer);
    onEvent({ kind: "offer", offer });
  };
  // Set from callbacks, so typed with `as`: a plain `= null` would narrow them.
  let atsSummary = null as Extract<ScanEvent, { kind: "summary" }> | null;
  let atsError = null as string | null;
  const ats = runDiscovery(filters, (e) => {
    if (e.kind === "offer") emit(e.offer);
    else if (e.kind === "summary") atsSummary = e;
    else if (e.kind === "error") atsError = e.message;
    else onEvent(e);
  }, signal, saved).catch((err: unknown) => {
    atsError = err instanceof Error ? err.message : "discovery failed";
    return [] as DiscoveredOffer[];
  });
  // Each source's offers go out as soon as it finishes, so a slow ATS child
  // never holds back the saved boards' results (or the other way round).
  const savedRun = runSavedBoards(filters, saved, onEvent, signal).then((run) => {
    for (const o of run.offers) emit(o);
    return run;
  });
  const [atsOffers, savedResult] = await Promise.all([ats, savedRun]);
  for (const o of atsOffers) emit(o);

  // No ATS summary means no ATS source finished: name them all as incomplete.
  const atsBase = atsSummary ?? { kind: "summary" as const, companiesScanned: 0, unreachable: 0, matches: 0, incomplete: [...filters.ats] };
  onEvent(mergeSavedBoardsSummary(atsBase, { coverage: savedResult.coverage, matches: offers.length, sourceId: SAVED_BOARDS_SOURCE, droppedNoDate: savedResult.droppedNoDate }) as ScanEvent);
  // After the summary, as runDiscovery sends it: the client keeps any offers
  // and shows the ATS problem beside them.
  if (atsError) onEvent({ kind: "error", message: atsError });
  return offers;
}
