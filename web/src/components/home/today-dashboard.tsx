"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, CircleHelp, Sparkles, ArrowRight, Undo2, X } from "lucide-react";
import { instrumentSerif } from "@/lib/fonts";
import type { AwaitingAge, Application, InboxJob } from "@/lib/career-ops";
import type { DiscoveredOffer } from "@/lib/explore";
import { DiscoveryCard } from "@/components/explore/discovery-card";
import { FollowUpCard, type FollowUp } from "@/components/home/follow-up-card";
import { DecisionCard } from "@/components/home/decision-card";
import type { CardReason } from "@/lib/machine-summary.mjs";
import { QuickEvaluate } from "@/components/quick-evaluate";
import { LinkedInPaste } from "@/components/linkedin-paste";
import { FollowupsDueSectionSkeleton } from "@/components/page-loading-skeletons";
import { scoreNum } from "@/lib/format";
import { undoStatus } from "@/lib/pipeline-status.mjs";
import { pickAwaitingDecision, groupAwaiting, pickApplyNext, includeApplyTarget } from "@/lib/home/awaiting.mjs";
import { orderTodayQueue } from "@/lib/home/today-queue.mjs";
import { selectDueFollowups } from "@/lib/core/followup-view.mjs";
import { companyPresentation } from "@/lib/company-presentation.mjs";
import { ApplyNext } from "@/components/apply-next";
import { resolveHeroState, mayClaimAllClear, showsQueue, missingSourceLabel, displayCounts } from "@/lib/home/hero-state.mjs";
import { homeFollowupRemainder } from "@/lib/home/followups-shown.mjs";

// The retention "Today": a dual-loop action queue (the maintainer's
// "N new matches this week · M follow-ups due"). SUPPLY loop = fresh free-scan
// matches (zero tokens, /api/whats-new); DEMAND loop = follow-ups due
// (/api/followups). Each item one-tap actionable. Home stays a VIEW over the
// canonical files — every action dispatches a real registry action / route.
export function TodayDashboard({
  applications,
  reasons,
  legitimacy,
  inbox,
  applyFacts = {},
  ages = {},
  applyDay,
  initialFollowups,
  initialFresh,
}: {
  applications: Application[];
  reasons: Record<string, CardReason>;
  /** Block-G legitimacy per report number, read by the page from each report. */
  legitimacy: Record<string, string>;
  inbox: Pick<InboxJob, "url" | "done">[];
  inBetween: boolean;
  applyFacts?: Record<string, { pdfOnDisk: boolean; postingUrl: string }>;
  /** Days since found and posted, and the last still-open check, per row number. */
  ages?: Record<string, AwaitingAge>;
  /** Server calendar day. Apply next does not read the browser clock. */
  applyDay: string;
  /** /api/followups as the page read it for the first HTML; absent when it was not ready in time. */
  initialFollowups?: LoopResult;
  /** /api/whats-new as the page read it for the first HTML; absent when it was not ready in time. */
  initialFresh?: LoopResult;
}) {
  // The page reads both loops for the first HTML when they answer quickly
  // (app/page.tsx). Seeded here, the sections and the headline paint in place
  // instead of arriving after hydration and pushing the page down.
  const seededFollowups = initialFollowups ? followupsState(initialFollowups) : null;
  const seededFresh = initialFresh ? freshState(initialFresh) : null;
  const [followups, setFollowups] = useState<FollowUp[]>(seededFollowups?.entries ?? []);
  const [overdue, setOverdue] = useState(seededFollowups?.overdue ?? 0);
  const [followupsLoading, setFollowupsLoading] = useState(!seededFollowups);
  const [followupsError, setFollowupsError] = useState(seededFollowups?.error ?? false);
  const [followupsEnabled, setFollowupsEnabled] = useState(seededFollowups?.enabled ?? true);
  const [upcoming, setUpcoming] = useState<FollowUp[]>(seededFollowups?.upcoming ?? []);
  const [fresh, setFresh] = useState<DiscoveredOffer[]>(seededFresh?.offers ?? []);
  const [freshCount, setFreshCount] = useState(seededFresh?.count ?? 0);
  const [freshLoading, setFreshLoading] = useState(!seededFresh);
  const [freshError, setFreshError] = useState(seededFresh?.error ?? false);
  const [decisionUndo, setDecisionUndo] = useState<{ n: string; label: string; busy?: boolean; error?: string } | null>(null);
  const requestGeneration = useRef(0);
  const seededOnMount = useRef({ followups: Boolean(seededFollowups), fresh: Boolean(seededFresh) });
  const router = useRouter();
  const dateLabel = useMemo(() => new Date().toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" }), []);

  const load = useCallback((which: { followups: boolean; fresh: boolean }) => {
    const generation = ++requestGeneration.current;
    const isLatest = () => generation === requestGeneration.current;
    if (which.followups) {
      setFollowupsLoading(true);
      setFollowupsError(false);
      fetch("/api/followups")
        .then(async (r) => {
          if (!isLatest()) return;
          const next = followupsState({ ok: r.ok, body: r.ok ? await r.json() : null });
          if (!isLatest()) return;
          if (next.error) { setFollowupsError(true); return; }
          setFollowups(next.entries);
          setOverdue(next.overdue);
          setFollowupsEnabled(next.enabled);
          setUpcoming(next.upcoming);
        })
        .catch(() => { if (isLatest()) setFollowupsError(true); })
        .finally(() => { if (isLatest()) setFollowupsLoading(false); });
    }
    if (which.fresh) {
      setFreshLoading(true);
      setFreshError(false);
      fetch("/api/whats-new")
        .then(async (r) => {
          if (!isLatest()) return;
          const next = freshState({ ok: r.ok, body: r.ok ? await r.json() : null });
          if (!isLatest()) return;
          if (next.error) { setFreshError(true); return; }
          setFresh(next.offers);
          setFreshCount(next.count);
        })
        .catch(() => { if (isLatest()) setFreshError(true); })
        .finally(() => { if (isLatest()) setFreshLoading(false); });
    }
  }, []);
  const refetch = useCallback(() => load({ followups: true, fresh: true }), [load]);

  useEffect(() => {
    // Only the loops the server could not answer in time are fetched on mount.
    const seeded = seededOnMount.current;
    if (!seeded.followups || !seeded.fresh) load({ followups: !seeded.followups, fresh: !seeded.fresh });
    // A worker (evaluate/pdf) just wrote a real tracker row — refresh the server
    // snapshot (applications/inbox props) + the client loops so the freshly-scored
    // role appears in "Awaiting your decision" without a manual reload.
    const onDone = () => {
      router.refresh();
      refetch();
    };
    window.addEventListener("co-job-done", onDone);
    return () => {
      window.removeEventListener("co-job-done", onDone);
      requestGeneration.current += 1;
    };
  }, [load, refetch, router]);

  // A Skip or Applied click removes its card on refresh, so the undo lives here.
  useEffect(() => {
    if (!decisionUndo || decisionUndo.busy || decisionUndo.error) return;
    const t = setTimeout(() => setDecisionUndo((current) => (current === decisionUndo ? null : current)), 5000);
    return () => clearTimeout(t);
  }, [decisionUndo]);

  const undoDecision = async (notice: { n: string; label: string }) => {
    setDecisionUndo({ ...notice, busy: true });
    try {
      await undoStatus(notice.n);
      setDecisionUndo(null);
      router.refresh();
    } catch (cause) {
      setDecisionUndo({ ...notice, error: cause instanceof Error ? cause.message : "Could not undo. Please try again." });
    }
  };

  // Awaiting decision: scored (Evaluated) but no terminal status yet. The
  // ordering lives in lib/home/awaiting.mjs so it can be tested — see the file
  // for why "first six in the array" was a bug waiting for #3529.
  const ranked = useMemo(() => pickAwaitingDecision(applications, scoreNum, 6, (row) => ages[row.n]?.open.state === "closed"), [applications, ages]);
  const applyTarget = useMemo(
    () => pickApplyNext(
      applications,
      scoreNum,
      (row) => (ages[row.n]?.open.state === "closed" ? "" : reasons[row.n]?.decision ?? ""),
      (row) => legitimacy[row.n],
      applyDay,
    ),
    [applications, reasons, legitimacy, applyDay, ages],
  );
  const awaiting = useMemo(() => includeApplyTarget(ranked, applyTarget), [ranked, applyTarget]);
  // With the legitimacy, a flagged posting is grouped as the report page
  // labels it (#5300).
  const awaitingGroups = useMemo(
    () => groupAwaiting(awaiting, (a) => legitimacy[a.n], (a) => ages[a.n]?.open.state === "closed"),
    [awaiting, legitimacy, ages],
  );

  const newThisWeek = freshCount;
  const dataLoading = followupsLoading || freshLoading;
  const dataError = followupsError || freshError;
  // Derived from the flags refetch() already maintains — no second fetch loop
  // and no second source of truth. The only thing added is the distinction
  // dataError cannot make: a failure with known work still has a queue to show.
  const heroState = resolveHeroState({
    followupsLoading,
    freshLoading,
    followupsError,
    freshError,
    overdue,
    newThisWeek,
    awaitingCount: awaiting.length,
  });
  const allClear = mayClaimAllClear(heroState);
  const missingSources = missingSourceLabel({ followupsError, freshError });
  // Printed instead of the raw state: refetch() leaves the previous count in
  // place when a source fails, so `overdue` can still hold a number from before
  // the outage. See displayCounts().
  const shown = displayCounts({ followupsError, freshError, overdue, newThisWeek });
  const followupRest = homeFollowupRemainder(followups.length, overdue);
  const inboxUrls = useMemo(() => new Set(inbox.map((j) => j.url)), [inbox]);
  const dueFollowups = useMemo(
    () => selectDueFollowups(followups, Math.max(followups.length, 1)),
    [followups],
  );
  const queueLead = orderTodayQueue([
    { kind: "follow-up", due: true, count: shown.overdue },
    { kind: "match", due: false, count: shown.newThisWeek },
  ]).filter((item) => item.count > 0);

  return (
    <div className="mx-auto max-w-5xl px-6 py-10 max-sm:pb-24">
      <section className="dot-bg relative overflow-hidden rounded-2xl border border-border bg-surface/40 px-7 py-10 md:px-10 md:py-12">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted">
            <span className="text-faint">//</span> today · <span className="tabular-nums">{dateLabel}</span>
          </p>
          <h1 className={`${instrumentSerif.className} mt-3 text-4xl leading-[1.05] text-landing md:text-5xl`}>
            {heroState === "loading" ? (
              <>Your career queue is loading.</>
            ) : heroState === "unavailable" ? (
              <>Some updates are unavailable.</>
            ) : allClear ? (
              <>You&apos;re all caught up.</>
            ) : showsQueue(heroState) ? (
              <>
                {queueLead.map((item, index) => (
                  <span key={item.kind}>
                    {index > 0 && <span className="text-faint"> · </span>}
                    {item.kind === "follow-up" ? (
                      <>
                        <span className="text-brand-text tabular-nums">{item.count}</span> follow-up{item.count === 1 ? "" : "s"} due
                      </>
                    ) : (
                      <>
                        <span className="text-brand-text tabular-nums">{item.count}</span> new match{item.count === 1 ? "" : "es"} this week
                      </>
                    )}
                  </span>
                ))}
                {/* queue-partial with work known only from the server snapshot:
                    both loops are down but the pipeline still has decisions
                    waiting, so the queue is real while neither count is. */}
                {queueLead.length === 0 && <>Your queue is waiting.</>}
              </>
            ) : (
              <>Your queue is waiting.</>
            )}
          </h1>
          <p className="mt-4 max-w-xl text-sm text-muted">
            {heroState === "unavailable"
              ? "We couldn't load all of today's updates. Try again."
              : heroState === "queue-partial"
                ? `${missingSources} could not be read, so this may be missing work. What loaded is below.`
                : allClear
                  ? "I'll keep scanning the market in the background and surface anything that fits."
                  : followupsEnabled
                    ? "Your action queue for today — discovery and follow-ups, in one place."
                    : "Your action queue for today, in one place."}
          </p>
          <div className="mt-6 flex flex-wrap gap-2.5">
            <Link href="/explore" className="inline-flex items-center gap-2 rounded-full bg-brand px-5 py-2.5 text-sm font-medium text-brand-foreground transition hover:bg-brand-200 max-sm:min-h-[44px]">
              Find new roles <ArrowRight className="size-4" />
            </Link>
            <Link href="/pipeline" className="inline-flex items-center gap-2 rounded-full border border-border px-5 py-2.5 text-sm font-medium text-foreground transition hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]">
              Open pipeline
            </Link>
          </div>
          <QuickEvaluate />
        </div>
      </section>

      {dataError && !dataLoading && (
        <div role="alert" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface/40 px-5 py-4 text-sm text-muted">
          <p>{missingSources} could not be loaded.</p>
          <button type="button" onClick={refetch} className="font-medium text-brand-text hover:underline">Retry updates</button>
        </div>
      )}

      {/* A. Follow-ups due (demand loop) */}
      {followupsLoading ? (
        <FollowupsDueSectionSkeleton />
      ) : followupsError ? (
        null
      ) : dueFollowups.length > 0 ? (
        <Section icon={Bell} title="Follow-ups due" hint="Keep your applications alive — a nudge beats silence">
          <div className="grid gap-2.5">
            {dueFollowups.map((f) => (
              // Refetch (not a local decrement) so the parent's followups/upcoming
              // stay in sync with the server. Logging the LAST due item must flip this
              // section over to "Upcoming" instead of leaving it empty.
              <FollowUpCard key={`${f.num}-${f.company}`} followup={f} onLogged={refetch} />
            ))}
          </div>
          {followupRest.hidden > 0 && (
            <Link href="/followups" className="mt-3 inline-flex items-center text-sm text-muted transition hover:text-brand-text max-sm:min-h-[44px]">
              See all {followupRest.total} {followupRest.total === 1 ? "follow-up" : "follow-ups"}
            </Link>
          )}
        </Section>
      ) : null}

      {!followupsLoading && !followupsError && upcoming.length > 0 && (
        <Section icon={Bell} title="Upcoming" hint="Not due yet">
          <ul className="grid gap-2">
            {upcoming.map((item) => (
              <li key={`${item.num ?? item.company}-${item.nextFollowupDate ?? ""}`}>
                <Link
                  href={item.num != null ? `/pipeline/${item.num}` : "/followups"}
                  className="text-sm text-muted hover:text-brand-text"
                >
                  <span className="font-medium text-foreground">{item.company}</span>
                  {item.role ? <span> · {item.role}</span> : null}
                  {item.nextFollowupDate ? <span className="text-faint"> · {item.nextFollowupDate}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* B. Awaiting your decision */}
      {awaiting.length > 0 && (
        <Section icon={CircleHelp} title="Awaiting your decision" hint="Best score first, closed postings last">
          {applyTarget && (
            <ApplyNext
              n={applyTarget.n}
              company={companyPresentation(applyTarget).label}
              score={applyTarget.score}
              pdfOnDisk={applyFacts[applyTarget.n]?.pdfOnDisk ?? false}
              postingUrl={applyFacts[applyTarget.n]?.postingUrl ?? ""}
            />
          )}
          {awaitingGroups.map(([label, group]) => (
            <div key={label} className="mb-3">
              <h3 className="mb-2 text-xs font-medium text-faint">{label}</h3>
              <div className="grid gap-2.5 sm:grid-cols-2 md:max-lg:grid-cols-1">
                {group.map((a) => (
                  <DecisionCard
                    key={a.n}
                    app={a}
                    reason={reasons[a.n]}
                    age={ages[a.n]}
                    onDecided={(status) => {
                      const company = companyPresentation(a).label;
                      setDecisionUndo({ n: a.n, label: status === "Applied" ? `Marked ${company} applied` : `Skipped ${company}` });
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
        </Section>
      )}

      {/* C. Fresh matches this week (supply loop) */}
      {!freshError && fresh.length > 0 && (
        <Section icon={Sparkles} title="Fresh matches this week" hint="Found by your free scans · 0 tokens">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {fresh.slice(0, 6).map((o) => (
              <DiscoveryCard key={o.url} offer={o} inPipeline={inboxUrls.has(o.url)} />
            ))}
          </div>
          {fresh.length > 6 && (
            <Link href="/explore?view=fresh" className="mt-3 inline-flex items-center text-sm text-muted transition hover:text-brand-text max-sm:min-h-[44px]">
              See all {freshCount} →
            </Link>
          )}
        </Section>
      )}

      {allClear && upcoming.length === 0 && (
        <div className="mt-8 rounded-2xl border border-border bg-surface/30 px-6 py-10 text-center">
          <Sparkles className="mx-auto size-6 text-brand-text" />
          <p className="mx-auto mt-3 max-w-md text-sm text-muted">
            Nothing needs you right now. Run a <Link href="/explore" className="text-brand-text hover:underline">free scan</Link> to surface this week&apos;s roles, or check your <Link href="/pipeline" className="text-brand-text hover:underline">pipeline</Link>.
          </p>
        </div>
      )}

      <LinkedInPaste />

      {decisionUndo && (
        <div className="fixed inset-x-0 bottom-32 z-40 flex justify-center px-4 sm:bottom-6">
          <div className="inline-flex max-w-full flex-wrap items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-2 text-sm shadow-lg">
            <div className="min-w-0 flex-1 break-words">
              <span className="text-muted" role="status">{decisionUndo.label}</span>
              {decisionUndo.error && <p role="alert" className="text-red-700 dark:text-red-400">{decisionUndo.error}</p>}
            </div>
            <button type="button" onClick={() => void undoDecision(decisionUndo)} disabled={decisionUndo.busy} aria-busy={Boolean(decisionUndo.busy)} className="inline-flex shrink-0 items-center gap-1 font-medium text-brand-text disabled:opacity-50 max-sm:min-h-[44px]">
              <Undo2 className="size-3.5" /> {decisionUndo.busy ? "Undoing…" : decisionUndo.error ? "Retry undo" : "Undo"}
            </button>
            {decisionUndo.error && (
              <button type="button" onClick={() => setDecisionUndo(null)} aria-label="Dismiss" className="inline-flex shrink-0 items-center text-faint hover:text-muted max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:justify-center">
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** A loop's response: whether it was 2xx, and its JSON body. */
export type LoopResult = { ok: boolean; body: unknown };

// One reading of /api/followups for the seed and every refetch.
function followupsState({ ok, body }: LoopResult) {
  const d = (body ?? {}) as { available?: boolean; entries?: unknown; upcoming?: unknown; metadata?: { overdue?: number; urgent?: number } | null; followupsEnabled?: boolean };
  // The cadence route reports engine failures as HTTP 200 with
  // available:false; that is unavailable, not an empty action queue.
  const error = !ok || !body || d.available === false;
  return {
    error,
    // /api/followups already filters to urgency 'urgent'/'overdue' — due
    // now, never 'waiting'/'cold' (#86). Both count toward "due"; a
    // missing metadata.overdue must read as 0 due, never as "every entry
    // is overdue" (the old `?? d.entries?.length` fallback).
    entries: !error && Array.isArray(d.entries) ? (d.entries as FollowUp[]) : [],
    overdue: error ? 0 : (d.metadata?.overdue ?? 0) + (d.metadata?.urgent ?? 0),
    enabled: error ? true : d.followupsEnabled !== false,
    upcoming: !error && Array.isArray(d.upcoming) ? (d.upcoming as FollowUp[]) : [],
  };
}

// One reading of /api/whats-new for the seed and every refetch.
function freshState({ ok, body }: LoopResult) {
  const d = (body ?? {}) as { offers?: unknown; count?: unknown };
  const error = !ok || !body;
  const offers = !error && Array.isArray(d.offers) ? (d.offers as DiscoveredOffer[]) : [];
  const count = Number(d.count);
  return { error, offers, count: Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : offers.length };
}

function Section({ icon: Icon, title, hint, children }: { icon: React.ComponentType<{ className?: string }>; title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon className="size-4 shrink-0 text-brand-text" />
        <h2 className="text-sm font-semibold uppercase tracking-[0.16em] text-muted">{title}</h2>
        <span className="basis-full text-xs text-faint sm:basis-auto"><span className="hidden sm:inline">· </span>{hint}</span>
      </div>
      {children}
    </section>
  );
}
