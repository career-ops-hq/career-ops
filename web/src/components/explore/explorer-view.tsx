"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Compass, ChevronDown, RotateCcw, AlertTriangle, Sparkles, Settings } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/cn";
import { pageFrameWidthClass } from "@/components/page-frame";
import { instrumentSerif } from "@/lib/fonts";
import { normalizeTextKey } from "@/lib/core/normalize-text-key.mjs";
import { matchEvaluatedPosting } from "@/lib/evaluated-posting.mjs";
import { paramsToFilters, paramsToAi, SAVED_BOARDS_SOURCE, type ExploreFilters } from "@/lib/explore";
import { CHINA_PRESET } from "@/lib/employer-preset.mjs";
import { shouldStartScanOnLoad } from "@/lib/scan-on-load.mjs";
import { FilterBuilder } from "./filter-builder";
import { DiscoveringState } from "./discovering-state";
import { AiHuntView } from "./ai-hunt-view";
import { ExploreModeToggle } from "./explore-mode-toggle";
import { AiSearchBox } from "./ai-search-box";
import { ResultsList, type EnrichedOffer } from "./results-list";
import { renderExploreMsg, useExplore } from "./explore-provider";
import { ScheduleJobAction } from "./schedule-job-action";
import { useT } from "@/components/i18n-provider";
import { rich } from "@/lib/i18n/rich";
import { intlLocale, type T } from "@/lib/i18n";

/** "1,200" or "1,200 of 5,000", in the viewer's number format. */
function companiesLabel(t: T, scanned: number, available: number): string {
  const fmt = (n: number) => n.toLocaleString(intlLocale(t.locale));
  return available > scanned ? t("{a} of {b}", { a: fmt(scanned), b: fmt(available) }) : fmt(scanned);
}

// Same shape as core normalizeTextKey(s, " ") — never [^a-z0-9] (#2666).
const norm = (s: string) => normalizeTextKey(s, " ");
const CLI_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  copilot: "Copilot CLI",
  qwen: "Qwen CLI",
  antigravity: "Antigravity CLI",
};

export function ExplorerView({
  seed,
  savedBoardCount = 0,
  inboxUrls,
  evaluated,
  rootExists,
}: {
  seed: { filters: ExploreFilters; seededFrom: string[] };
  savedBoardCount?: number;
  inboxUrls: string[];
  evaluated: { n: string; company: string; role: string; url?: string }[];
  rootExists: boolean;
}) {
  const { filters, setFilters, initFilters, phase, running, offers, discover, loadFresh, status, employerOutcome, error, scannerMissing, mode, setMode, aiIntent, setAiIntent, discoverAI, companiesScanned, companiesAvailable, capHit, droppedNoDate, partial, sources } = useExplore();
  const t = useT();
  const scanNote =
    companiesScanned > 0
      ? t.n(companiesScanned, "Scanned {count} company", "Scanned {count} companies", { count: companiesLabel(t, companiesScanned, companiesAvailable) }) +
        (partial ? " · " + t("some sources were unreachable") : "") +
        "." +
        // A saved board can keep its own region or facet filter (Amazon's
        // loc_query, WTTJ's filters), applied upstream with no receipt marker:
        // the result covers the saved boards as saved, never beyond them.
        (sources[SAVED_BOARDS_SOURCE] ? " " + t("Your saved boards were read as saved in portals.yml, including any region or filter kept on a board.") : "")
      : undefined;
  const inited = useRef(false);
  const [refineOpen, setRefineOpen] = useState(false);
  const [cli, setCli] = useState<{ id: string | null; name?: string }>({ id: null });
  const [firstRun, setFirstRun] = useState(false);

  useEffect(() => {
    try {
      const id = JSON.parse(localStorage.getItem("career-ops:config") || "{}").cliId || null;
      setCli({ id, name: id ? CLI_NAMES[id] || id : undefined });
    } catch {
      setCli({ id: null });
    }
  }, []);

  // Initialize once from the URL (shareable search) or the server seed — without
  // clobbering anything the assistant set before this mount.
  useEffect(() => {
    if (inited.current) return;
    inited.current = true;
    const sp = new URLSearchParams(window.location.search);
    const ai = paramsToAi(sp);
    if (ai !== null) {
      setMode("ai");
      setAiIntent(ai);
    } else if (sp.get("view") === "fresh") {
      // Today's "See all N" (#84) hands off here instead of a bare config form —
      // load the SAME /api/whats-new offers it already showed, through the normal
      // results-phase UI. The config form (Refine search / Re-cast) stays reachable.
      // Force scan mode: a session restored in "ai" mode (sessionStorage rehydrate)
      // must not show the AI-search UI for this scan-only hand-off.
      setMode("scan");
      initFilters(seed.filters);
      void loadFresh();
    } else {
      initFilters(sp.toString() ? paramsToFilters(sp) : seed.filters);
      // Onboarding hand-off: ?run=1 on Explore starts the scan. Pipeline never does.
      if (shouldStartScanOnLoad(window.location.pathname, window.location.search)) {
        setFirstRun(true);
        void discover();
      }
    }
  }, [seed.filters, initFilters, setMode, setAiIntent, discover, loadFresh]);

  const enriched: EnrichedOffer[] = useMemo(() => {
    const trackedUrls = new Set(inboxUrls);
    return offers.map((o) => {
      const inPipeline = trackedUrls.has(o.url);
      const ev = matchEvaluatedPosting(evaluated, o, norm);
      return { ...o, inPipeline, evaluatedN: ev?.n };
    });
  }, [offers, inboxUrls, evaluated]);

  const isAi = mode === "ai";
  const isResults = phase === "results";
  const employer = filters.preset === CHINA_PRESET;
  const canDiscover = !running && (employer ? (filters.employers?.length ?? 0) > 0 : filters.ats.length > 0);
  const scanRunning = running && !isAi && !employer;
  // Keep one ResultsList mounted across scanning → revealing → results so
  // filter/sort/scroll and co-rise survive the 850ms reveal handoff.
  const showScanList = !isAi && offers.length > 0 && (scanRunning || isResults);

  if (running && isAi) return <AiHuntView cliName={cli.name} />;

  return (
    <div className={scanRunning ? undefined : cn("mx-auto px-5 py-8 md:px-8", pageFrameWidthClass.wide)}>
      <p role="status" aria-live="polite" aria-atomic="true" className="mb-4 text-sm text-muted">{!isAi && (employerOutcome?.message || (employer && running ? t("Scanning selected employers…") : ""))}</p>
      {scanRunning && <DiscoveringState />}
      {!scanRunning && (
        <>
      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2.5">
            <Compass className="size-6 text-brand-text" />
            <h1 className={`${instrumentSerif.className} text-3xl text-foreground`}>{t("Explore")}</h1>
          </div>
          <div className="w-full sm:ml-auto sm:w-auto">
            <ExploreModeToggle mode={mode} onChange={setMode} cliConfigured={!!cli.id} />
          </div>
        </div>
        {!isResults && (
          <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-muted">
            {isAi
              ? t("Describe the role in plain language — an AI hunts the open web for it, on your own AI. Candidates are unverified until you evaluate.")
              : employer ? t("Scan selected employer sites using your role and location terms, zero tokens. Open an original JD to check its details.") : t("Scan the public ATS network — Greenhouse, Lever, Ashby, Workday. Fresh postings matched to you, zero tokens. You only spend when you choose to evaluate one.")}
          </p>
        )}
      </header>

      {!rootExists && (
        <div className="mb-5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          {t("Your career-ops home isn’t set up yet — discovery needs a checkout with a profile to seed from.")}
        </div>
      )}

      {isAi ? (
        phase === "blocked" ? (
          <BlockedCard />
        ) : (
          <div className="space-y-6">
            <AiSearchBox
              intent={aiIntent}
              onIntent={setAiIntent}
              onSubmit={() => void discoverAI()}
              cliConfigured={!!cli.id}
              cliName={cli.name}
              onRunScan={() => setMode("scan")}
            />
            {phase === "results" && <ResultsList offers={enriched} />}
            {phase === "empty-loose" && (
              <EmptyState
                tone="loose"
                title={t("No public matches — yet.")}
                body={t("AI search reads what's public. Try broader intent, or run the free Scan over the ATS network.")}
                onRerun={() => setMode("scan")}
                rerunLabel={t("Run the free Scan")}
              />
            )}
            {phase === "failed" && <FailedCard msg={renderExploreMsg(t, error) || renderExploreMsg(t, status)} scannerMissing={scannerMissing} onRetry={() => void discoverAI()} />}
          </div>
        )
      ) : (
        <>
          {isResults && !employer ? (
            <div className="mb-6 rounded-xl border border-border bg-surface/30">
              <button type="button" onClick={() => setRefineOpen((v) => !v)} className="flex w-full items-center gap-2 px-4 py-3 text-sm font-medium text-foreground">
                <Compass className="size-4 text-brand-text" /> {t("Refine search")}
                <ChevronDown className={cn("ml-auto size-4 text-muted transition-transform", refineOpen && "rotate-180")} />
              </button>
              {refineOpen && (
                <div className="space-y-4 border-t border-border p-4">
                  <FilterBuilder filters={filters} onChange={setFilters} seededFrom={seed.seededFrom} savedBoardCount={savedBoardCount} disabled={running} />
                  <DiscoverBar canDiscover={canDiscover} onDiscover={discover} label={t("Re-cast (free)")} filters={filters} />
                </div>
              )}
            </div>
          ) : (
            <div className="mb-6 rounded-2xl border border-border bg-surface/30 p-5">
              <FilterBuilder filters={filters} onChange={setFilters} seededFrom={seed.seededFrom} savedBoardCount={savedBoardCount} disabled={running} />
              <div className="mt-5">
                <DiscoverBar canDiscover={canDiscover} onDiscover={discover} label={t("Discover (free)")} filters={filters} />
              </div>
            </div>
          )}

          {isResults && firstRun && !employerOutcome && (
            <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
              <Sparkles className="mt-0.5 size-4 shrink-0 text-emerald-500" />
              <p className="text-[13px] leading-relaxed text-foreground">
                {rich(t("These are live roles that match your CV. <free>Nothing here cost you a token.</free> Pick the one you're most curious about — Evaluate it and I'll tell you exactly how you score, and why."), {
                  free: (c) => <span className="text-emerald-800 dark:text-emerald-400">{c}</span>,
                })}
              </p>
            </div>
          )}

          {isResults && capHit && (
            <CappedBanner companiesScanned={companiesScanned} companiesAvailable={companiesAvailable} onRefine={() => setRefineOpen(true)} />
          )}
        </>
      )}
      </>
      )}

      {showScanList && (
        <div className={scanRunning ? cn("relative z-[1] mx-auto px-5 pb-10 md:px-8", pageFrameWidthClass.wide) : undefined}>
          <ResultsList offers={enriched} />
        </div>
      )}

      {!scanRunning && !isAi && (
        <>
          {!employerOutcome && phase === "empty-current" && (
            <EmptyState
              tone="good"
              title={t("You're all caught up.")}
              body={t("Nothing new since your last scan. Your pipeline is current — that's the goal.")}
              note={scanNote}
              onRerun={() => {
                setFilters({ ...filters, sinceDays: Math.max(filters.sinceDays, 30) });
                void discover();
              }}
              rerunLabel={t("Look back 30 days")}
            />
          )}
          {!employerOutcome && phase === "empty-loose" && (
            <EmptyState
              tone="loose"
              title={t("No fresh matches — yet.")}
              body={t("Discovery is free — loosen and re-cast as often as you want.")}
              note={scanNote}
              onRerun={() => {
                setFilters({ ...filters, sinceDays: 30, block: [], allow: [] });
                void discover();
              }}
              rerunLabel={t("Widen to 30 days · clear location")}
            />
          )}
          {!employerOutcome && phase === "degraded" && (
            <DegradedCard
              onRetry={() => void discover()}
              companiesScanned={companiesScanned}
              companiesAvailable={companiesAvailable}
              capHit={capHit}
              droppedNoDate={droppedNoDate}
              partial={partial}
            />
          )}
          {!employerOutcome && phase === "failed" && <FailedCard msg={renderExploreMsg(t, error) || renderExploreMsg(t, status)} scannerMissing={scannerMissing} onRetry={() => void discover()} />}
        </>
      )}
    </div>
  );
}

function DiscoverBar({ canDiscover, onDiscover, label, filters }: { canDiscover: boolean; onDiscover: () => void; label: string; filters: ExploreFilters }) {
  const { running } = useExplore();
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        disabled={!canDiscover && !running}
        aria-disabled={!canDiscover}
        aria-describedby={filters.preset === CHINA_PRESET ? "employer-selection" : undefined}
        onClick={() => { if (canDiscover) onDiscover(); }}
        className="inline-flex items-center gap-2 rounded-xl bg-brand px-5 py-2.5 text-sm font-semibold text-brand-foreground shadow-sm transition-all hover:brightness-110 disabled:opacity-50 max-sm:min-h-[44px]"
      >
        <Compass className="size-4" /> {label}
      </button>
      {filters.preset !== CHINA_PRESET && <ScheduleJobAction filters={filters} />}
      <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
        <span className="size-1.5 rounded-full bg-emerald-500" />
        {t("Evaluating a role later costs tokens. Discovering never does.")}
      </span>
    </div>
  );
}

function EmptyState({ tone, title, body, note, onRerun, rerunLabel }: { tone: "good" | "loose"; title: string; body: string; note?: string; onRerun: () => void; rerunLabel: string }) {
  return (
    <div className="rounded-2xl border border-border bg-surface/30 px-6 py-12 text-center">
      <div className={cn("mx-auto grid size-12 place-items-center rounded-full", tone === "good" ? "bg-emerald-500/12 text-emerald-500" : "bg-brand-soft text-brand-text")}>
        <Sparkles className="size-6" />
      </div>
      <h2 className={`${instrumentSerif.className} mt-4 text-2xl text-foreground`}>{title}</h2>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-muted">{body}</p>
      {note && <p className="mx-auto mt-1 max-w-md text-[12px] text-faint">{note}</p>}
      <button onClick={onRerun} className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface/50 px-3.5 py-2 text-sm font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand-text">
        <RotateCcw className="size-4" /> {rerunLabel}
      </button>
    </div>
  );
}

function DegradedCard({
  onRetry,
  companiesScanned,
  companiesAvailable,
  capHit,
  droppedNoDate,
  partial,
}: {
  onRetry: () => void;
  companiesScanned: number;
  companiesAvailable: number;
  capHit: boolean;
  droppedNoDate: number;
  partial: boolean;
}) {
  const t = useT();
  // 0 results, but the scan was NOT a clean full search → never "all caught up".
  // Pick the most informative reason (authoritative when the scanner's --json mode
  // is available; otherwise the 0-companies fallback).
  let title = t("The scan ran, but couldn’t reach any sources.");
  let body = t("The public ATS directories didn’t respond — usually a transient network hiccup or rate-limit, so nothing could be searched. This isn’t “all caught up”; a retry in a moment usually clears it.");
  if (companiesScanned > 0 && capHit) {
    title = t("No matches in the slice we searched.");
    body = t("The scan is capped, so it only searched {companies} companies — not the whole network. Raise scan depth (Refine search) or narrow your roles, then re-cast to look deeper.", {
      companies: companiesLabel(t, companiesScanned, companiesAvailable),
    });
  } else if (companiesScanned > 0 && droppedNoDate > 0) {
    title = t("Fresh-looking roles were skipped for missing dates.");
    body = t.n(
      droppedNoDate,
      "{count} posting matched but had no clear publish date, so the freshness filter dropped them. Widening the time window often brings dated equivalents back.",
      "{count} postings matched but had no clear publish date, so the freshness filter dropped them. Widening the time window often brings dated equivalents back.",
      { count: droppedNoDate.toLocaleString(intlLocale(t.locale)) },
    );
  } else if (companiesScanned > 0 && partial) {
    title = t("Some job boards were unreachable.");
    body = t("The scan searched {n} companies, but one or more sources didn’t respond — so this is a partial result, not “all caught up”. A retry usually clears it.", {
      n: companiesScanned.toLocaleString(intlLocale(t.locale)),
    });
  }
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 text-center">
      <AlertTriangle className="mx-auto size-6 text-amber-500" />
      <p className="mt-2 text-sm font-medium text-foreground">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-[13px] text-muted">{body}</p>
      <button onClick={onRetry} className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-brand-soft px-3 py-1.5 text-sm font-medium text-brand-text">
        <RotateCcw className="size-4" /> {t("Retry the scan")}
      </button>
    </div>
  );
}

function CappedBanner({ companiesScanned, companiesAvailable, onRefine }: { companiesScanned: number; companiesAvailable: number; onRefine: () => void }) {
  const t = useT();
  // Results ARE present, but the scan was capped — tell the user there's more, so a
  // partial list never reads as "everything there is".
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-4 py-2.5 text-[13px]">
      <span className="text-foreground">
        {t("Showing a capped slice — searched {companies} companies.", { companies: companiesLabel(t, companiesScanned, companiesAvailable) })}
      </span>
      <button onClick={onRefine} className="font-medium text-brand-text hover:underline">
        {t("Raise scan depth to search deeper")}
      </button>
    </div>
  );
}

function FailedCard({ msg, scannerMissing, onRetry }: { msg: string; scannerMissing: boolean; onRetry: () => void }) {
  const t = useT();
  // The scanner-missing case (data-only / pre-scan-ats-full checkout) must NOT
  // offer a "Try again" that re-fails forever — give a real next step instead.
  // The caller decides this from the response body's SCANNER_MISSING code, never
  // from the error text and never from the bare 400: a runtime scan error ("The
  // scanner returned no readable output.") mentions the scanner too, and 400 is
  // a shared channel that also carries malformed-request and MODE_MISSING
  // failures. Neither may be misreported as a broken checkout.
  if (scannerMissing) {
    return (
      <div className="rounded-2xl border border-border bg-surface/30 px-6 py-10 text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-full bg-brand-soft text-brand-text">
          <Compass className="size-6" />
        </div>
        <h2 className={`${instrumentSerif.className} mt-4 text-2xl text-foreground`}>{t("Discovery needs the full toolkit")}</h2>
        <p className="mx-auto mt-1.5 max-w-md text-sm text-muted">
          {t("Your career-ops home looks data-only or is on an older version. The free scanner ships with a complete checkout — update career-ops, or paste a job URL on the pipeline to evaluate it directly.")}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Link href="/pipeline" className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-2 text-sm font-semibold text-brand-foreground transition hover:brightness-110">
            {t("Open pipeline")}
          </Link>
          <Link href="/config" className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3.5 py-2 text-sm font-medium text-foreground transition hover:border-brand/40 hover:text-brand-text">
            {t("Open Config")}
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 text-center">
      <AlertTriangle className="mx-auto size-6 text-amber-500" />
      <p className="mt-2 text-sm font-medium text-foreground">{t("Couldn’t finish the search.")}</p>
      <p className="mt-1 text-[13px] text-muted">{msg}</p>
      <button onClick={onRetry} className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-brand-soft px-3 py-1.5 text-sm font-medium text-brand-text">
        <RotateCcw className="size-4" /> {t("Try again")}
      </button>
    </div>
  );
}

function BlockedCard() {
  const t = useT();
  return (
    <div className="rounded-2xl border border-border bg-surface/30 px-6 py-12 text-center">
      <div className="mx-auto grid size-12 place-items-center rounded-full bg-brand-soft text-brand-text">
        <Sparkles className="size-6" />
      </div>
      <h2 className={`${instrumentSerif.className} mt-4 text-2xl text-foreground`}>{t("AI search needs a CLI")}</h2>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-muted">
        {t("Connect Claude Code, Gemini, or any agent CLI — your key, your tokens, your machine. The free Scan stays available without one.")}
      </p>
      <Link href="/config" className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-2 text-sm font-semibold text-brand-foreground transition hover:brightness-110">
        <Settings className="size-4" /> {t("Open Config")}
      </Link>
    </div>
  );
}
