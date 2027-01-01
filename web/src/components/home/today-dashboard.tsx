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
import { scoreLegend } from "@/lib/score-claims.mjs";
import { LinkedInPaste } from "@/components/linkedin-paste";
import { FollowupsDueSectionSkeleton } from "@/components/page-loading-skeletons";
import { scoreNum } from "@/lib/format";
import { undoStatus } from "@/lib/pipeline-status.mjs";
import { pickAwaitingDecision, groupAwaiting, pickApplyNext, includeApplyTarget, rowKeys } from "@/lib/home/awaiting.mjs";
import { orderTodayQueue } from "@/lib/home/today-queue.mjs";
import { selectDueFollowups } from "@/lib/core/followup-view.mjs";
import { companyPresentation } from "@/lib/company-presentation.mjs";
import { ApplyNext } from "@/components/apply-next";
import { resolveHeroState, mayClaimAllClear, showsQueue, missingSourceLabel, displayCounts } from "@/lib/home/hero-state.mjs";
import { homeFollowupRemainder } from "@/lib/home/followups-shown.mjs";
import { useT } from "@/components/i18n-provider";
import { rich } from "@/lib/i18n/rich";
import { intlLocale } from "@/lib/i18n";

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
  staleConfigError = null,
  applyDay,
}: {
  applications: Application[];
  /** The report's call for a row. This and the three records below are filed
   *  under rowKeys(applications), the row's place in the list, not its number. */
  reasons: Record<string, CardReason>;
  /** Block-G legitimacy per row, read by the page from the row's own report. */
  legitimacy: Record<string, string>;
  inbox: Pick<InboxJob, "url" | "done">[];
  inBetween: boolean;
  applyFacts?: Record<string, { pdfOnDisk: boolean; postingUrl: string; sharedNumber?: boolean }>;
  /** Days since found and posted, and the last still-open check, per row. */
  ages?: Record<string, AwaitingAge>;
  /** Why portals.yml could not be read for the Stale threshold; the cards then use 60 days. */
  staleConfigError?: string | null;
  /** Server calendar day. Apply next does not read the browser clock. */
  applyDay: string;
}) {
  const [followups, setFollowups] = useState<FollowUp[]>([]);
  const [overdue, setOverdue] = useState(0);
  const [followupsLoading, setFollowupsLoading] = useState(true);
  const [followupsError, setFollowupsError] = useState(false);
  const [followupsEnabled, setFollowupsEnabled] = useState(true);
  const [upcoming, setUpcoming] = useState<FollowUp[]>([]);
  const [fresh, setFresh] = useState<DiscoveredOffer[]>([]);
  const [freshCount, setFreshCount] = useState(0);
  const [freshLoading, setFreshLoading] = useState(true);
  const [freshError, setFreshError] = useState(false);
  const [decisionUndo, setDecisionUndo] = useState<{ n: string; label: string; busy?: boolean; error?: string } | null>(null);
  const [savingDecisions, setSavingDecisions] = useState<string[]>([]);
  const requestGeneration = useRef(0);
  const router = useRouter();
  const t = useT();
  const dateLabel = useMemo(
    () => new Date().toLocaleDateString(intlLocale(t.locale), { weekday: "long", month: "short", day: "numeric" }),
    [t.locale],
  );

  const refetch = useCallback(() => {
    const generation = ++requestGeneration.current;
    const isLatest = () => generation === requestGeneration.current;
    setFollowupsLoading(true);
    setFollowupsError(false);
    fetch("/api/followups")
      .then((r) => {
        if (!r.ok) throw new Error("Follow-ups request failed");
        return r.json();
      })
      .then((d) => {
        if (!isLatest()) return;
        // The cadence route reports engine failures as HTTP 200 with
        // available:false; that is unavailable, not an empty action queue.
        if (d.available === false) throw new Error("Follow-ups unavailable");
        // /api/followups already filters to urgency 'urgent'/'overdue' — due
        // now, never 'waiting'/'cold' (#86). Both count toward "due"; a
        // missing metadata.overdue must read as 0 due, never as "every entry
        // is overdue" (the old `?? d.entries?.length` fallback).
        setFollowups(Array.isArray(d.entries) ? d.entries : []);
        setOverdue((d.metadata?.overdue ?? 0) + (d.metadata?.urgent ?? 0));
        setFollowupsEnabled(d.followupsEnabled !== false);
        setUpcoming(Array.isArray(d.upcoming) ? d.upcoming : []);
      })
      .catch(() => { if (isLatest()) setFollowupsError(true); })
      .finally(() => { if (isLatest()) setFollowupsLoading(false); });
    setFreshLoading(true);
    setFreshError(false);
    fetch("/api/whats-new")
      .then((r) => {
        if (!r.ok) throw new Error("Fresh matches request failed");
        return r.json();
      })
      .then((d) => {
        if (!isLatest()) return;
        const offers = Array.isArray(d.offers) ? d.offers : [];
        const count = Number(d.count);
        setFresh(offers);
        setFreshCount(Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : offers.length);
      })
      .catch(() => { if (isLatest()) setFreshError(true); })
      .finally(() => { if (isLatest()) setFreshLoading(false); });
  }, []);

  useEffect(() => {
    refetch();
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
  }, [refetch, router]);

  // A Skip or Applied click removes its card on refresh, so the undo lives here.
  useEffect(() => {
    if (!decisionUndo || decisionUndo.busy || decisionUndo.error) return;
    const timer = setTimeout(() => setDecisionUndo((current) => (current === decisionUndo ? null : current)), 5000);
    return () => clearTimeout(timer);
  }, [decisionUndo]);

  const undoDecision = async (notice: { n: string; label: string }) => {
    setDecisionUndo({ ...notice, busy: true });
    try {
      await undoStatus(notice.n);
      setDecisionUndo(null);
      router.refresh();
    } catch (cause) {
      setDecisionUndo({ ...notice, error: cause instanceof Error ? cause.message : t("Could not undo. Please try again.") });
    }
  };

  // Awaiting decision: scored (Evaluated) but no terminal status yet. The
  // ordering lives in lib/home/awaiting.mjs so it can be tested — see the file
  // for why "first six in the array" was a bug waiting for #3529.
  const keyOf = useMemo(() => rowKeys(applications), [applications]);
  const ranked = useMemo(() => pickAwaitingDecision(applications, scoreNum, 6, (row) => ages[keyOf(row)]?.open.state === "closed"), [applications, ages, keyOf]);
  const applyTarget = useMemo(
    () => pickApplyNext(
      applications,
      scoreNum,
      (row) => (ages[keyOf(row)]?.open.state === "closed" ? "" : reasons[keyOf(row)]?.decision ?? ""),
      (row) => legitimacy[keyOf(row)],
      applyDay,
    ),
    [applications, reasons, legitimacy, applyDay, ages, keyOf],
  );
  const awaiting = useMemo(() => includeApplyTarget(ranked, applyTarget), [ranked, applyTarget]);
  // With the legitimacy, a flagged posting is grouped as the report page
  // labels it (#5300).
  const awaitingGroups = useMemo(
    () => groupAwaiting(awaiting, (a) => legitimacy[keyOf(a)], (a) => ages[keyOf(a)]?.open.state === "closed"),
    [awaiting, legitimacy, ages, keyOf],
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
  const localizedMissingSources =
    missingSources === "follow-ups"
      ? t("follow-ups")
      : missingSources === "fresh matches"
        ? t("fresh matches")
        : missingSources === "follow-ups and fresh matches"
          ? t("follow-ups and fresh matches")
          : missingSources;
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
            <span className="text-faint">//</span> {t("today")} · <span className="tabular-nums">{dateLabel}</span>
          </p>
          <h1 className={`${instrumentSerif.className} mt-3 text-4xl leading-[1.05] text-landing md:text-5xl`}>
            {heroState === "loading" ? (
              <>{t("Your career queue is loading.")}</>
            ) : heroState === "unavailable" ? (
              <>{t("Some updates are unavailable.")}</>
            ) : allClear ? (
              <>{t("You're all caught up.")}</>
            ) : showsQueue(heroState) ? (
              <>
                {queueLead.map((item, index) => (
                  <span key={item.kind}>
                    {index > 0 && <span className="text-faint"> · </span>}
                    {item.kind === "follow-up" ? (
                      <>
                        {rich(t.n(item.count, "{count} follow-up due", "{count} follow-ups due"), {
                          count: <span className="text-brand-text tabular-nums">{item.count}</span>,
                        })}
                      </>
                    ) : (
                      <>
                        {rich(t.n(item.count, "{count} new match this week", "{count} new matches this week"), {
                          count: <span className="text-brand-text tabular-nums">{item.count}</span>,
                        })}
                      </>
                    )}
                  </span>
                ))}
                {/* queue-partial with work known only from the server snapshot:
                    both loops are down but the pipeline still has decisions
                    waiting, so the queue is real while neither count is. */}
                {queueLead.length === 0 && <>{t("Your queue is waiting.")}</>}
              </>
            ) : (
              <>{t("Your queue is waiting.")}</>
            )}
          </h1>
          <p className="mt-4 max-w-xl text-sm text-muted">
            {heroState === "unavailable"
              ? t("We couldn't load all of today's updates. Try again.")
              : heroState === "queue-partial"
                ? t("{sources} could not be read, so this may be missing work. What loaded is below.", { sources: localizedMissingSources ?? "" })
                : allClear
                  ? t("I'll keep scanning the market in the background and surface anything that fits.")
                  : followupsEnabled
                    ? t("Your action queue for today — discovery and follow-ups, in one place.")
                    : t("Your action queue for today, in one place.")}
          </p>
          <div className="mt-6 flex flex-wrap gap-2.5">
            <Link href="/explore" className="inline-flex items-center gap-2 rounded-full bg-brand px-5 py-2.5 text-sm font-medium text-brand-foreground transition hover:bg-brand-200 max-sm:min-h-[44px]">
              {t("Find new roles")} <ArrowRight className="size-4" />
            </Link>
            <Link href="/pipeline" className="inline-flex items-center gap-2 rounded-full border border-border px-5 py-2.5 text-sm font-medium text-foreground transition hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]">
              {t("Open pipeline")}
            </Link>
          </div>
          <QuickEvaluate />
        </div>
      </section>

      {dataError && !dataLoading && (
        <div role="alert" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface/40 px-5 py-4 text-sm text-muted">
          <p>{t("{sources} could not be loaded.", { sources: localizedMissingSources ?? "" })}</p>
          <button type="button" onClick={refetch} className="font-medium text-brand-text hover:underline">{t("Retry updates")}</button>
        </div>
      )}

      {/* A. Follow-ups due (demand loop) */}
      {followupsLoading && <FollowupsDueSectionSkeleton />}
      {/* Hidden, not removed, while the list loads or could not load: only the
          card itself knows that its save failed. */}
      {dueFollowups.length > 0 && (
        <Section icon={Bell} title={t("Follow-ups due")} hint={t("Keep your applications alive — a nudge beats silence")} hidden={followupsLoading || followupsError}>
          <div className="grid gap-2.5">
            {dueFollowups.map((f, i) => (
              // Refetch (not a local decrement) so the parent's followups/upcoming
              // stay in sync with the server. Logging the LAST due item must flip this
              // section over to "Upcoming" instead of leaving it empty.
              <FollowUpCard key={rowKey(dueFollowups, i, (row) => `${row.num}-${row.company}`)} followup={f} onLogged={refetch} />
            ))}
          </div>
          {followupRest.hidden > 0 && (
            <Link href="/followups" className="mt-3 inline-flex items-center text-sm text-muted transition hover:text-brand-text max-sm:min-h-[44px]">
              {t.n(followupRest.total, "See all {n} follow-up", "See all {n} follow-ups")}
            </Link>
          )}
        </Section>
      )}

      {!followupsLoading && !followupsError && upcoming.length > 0 && (
        <Section icon={Bell} title={t("Upcoming")} hint={t("Not due yet")}>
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
        <Section icon={CircleHelp} title={t("Awaiting your decision")} hint={t("Best score first, closed postings last")}>
          {staleConfigError && (
            <p role="alert" data-testid="stale-config-error" className="mb-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-400">
              {t("Stale badges use 60 days because {problem}.", { problem: staleConfigError })}{" "}
              <Link href="/portals" className="underline">{t("Fix portals.yml")}</Link>
            </p>
          )}
          <p className="mb-3 max-w-3xl text-[13px] leading-relaxed text-muted">
            <span className="font-medium text-foreground">{t("Score")}</span> {t("is the fit out of 5 from the evaluation report:")}{" "}
            {scoreLegend().map((band, index) => (
              <span key={band.id}>
                {index > 0 && " · "}
                <span className="whitespace-nowrap">
                  <span className="tabular-nums">{band.range.startsWith("below ") ? t("below {score}", { score: band.range.slice(6) }) : t("{score} and up", { score: band.range.replace(" and up", "") })}</span> = {t(band.label).toLowerCase()}
                </span>
              </span>
            ))}
            . {t("Skip here marks the role Discarded. Applied records that you sent it.")}
          </p>
          {applyTarget && (
            <ApplyNext
              n={applyTarget.n}
              company={companyPresentation(applyTarget).label}
              score={applyTarget.score}
              pdfOnDisk={applyFacts[keyOf(applyTarget)]?.pdfOnDisk ?? false}
              postingUrl={applyFacts[keyOf(applyTarget)]?.postingUrl ?? ""}
              sharedNumber={applyFacts[keyOf(applyTarget)]?.sharedNumber ?? false}
            />
          )}
          {awaitingGroups.map(([label, group]) => (
            <div key={label} className="mb-3">
              <h3 className="mb-2 text-xs font-medium text-faint">{label}</h3>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {group.map((a, i) => (
                  // A number of its own is enough, and lets a failed save outlive an
                  // edited row. A repeated one needs the role too, or its Retry could
                  // end up on the card of the other role.
                  <DecisionCard
                    key={applications.some((other) => other !== a && other.n === a.n) ? rowKey(group, i, (row) => `${row.n}-${row.company}-${row.role}`) : a.n}
                    app={a}
                    reason={reasons[keyOf(a)]}
                    age={ages[keyOf(a)]}
                    saving={savingDecisions.includes(a.n)}
                    onSaving={(on) => setSavingDecisions((current) => (on ? [...current, a.n] : current.filter((n) => n !== a.n)))}
                    onDecided={(status) => {
                      const company = companyPresentation(a).label;
                      setDecisionUndo({ n: a.n, label: status === "Applied" ? t("Marked {company} applied", { company }) : t("Skipped {company}", { company }) });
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
        <Section icon={Sparkles} title={t("Fresh matches this week")} hint={t("Found by your free scans · 0 tokens")}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {fresh.slice(0, 6).map((o) => (
              <DiscoveryCard key={o.url} offer={o} inPipeline={inboxUrls.has(o.url)} />
            ))}
          </div>
          {fresh.length > 6 && (
            <Link href="/explore?view=fresh" className="mt-3 inline-flex items-center text-sm text-muted transition hover:text-brand-text max-sm:min-h-[44px]">
              {t("See all {n} →", { n: freshCount })}
            </Link>
          )}
        </Section>
      )}

      {allClear && upcoming.length === 0 && (
        <div className="mt-8 rounded-2xl border border-border bg-surface/30 px-6 py-10 text-center">
          <Sparkles className="mx-auto size-6 text-brand-text" />
          <p className="mx-auto mt-3 max-w-md text-sm text-muted">
            {rich(t("Nothing needs you right now. Run a <scan>free scan</scan> to surface this week's roles, or check your <pipe>pipeline</pipe>."), {
              scan: (c) => <Link href="/explore" className="text-brand-text hover:underline">{c}</Link>,
              pipe: (c) => <Link href="/pipeline" className="text-brand-text hover:underline">{c}</Link>,
            })}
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
              <Undo2 className="size-3.5" /> {decisionUndo.busy ? t("Undoing…") : decisionUndo.error ? t("Retry undo") : t("Undo")}
            </button>
            {decisionUndo.error && (
              <button type="button" onClick={() => setDecisionUndo(null)} aria-label={t("Dismiss")} className="inline-flex shrink-0 items-center text-faint hover:text-muted max-sm:min-h-[44px] max-sm:min-w-[44px] max-sm:justify-center">
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Cards outlive a reload, so each needs a key of its own even when the tracker
 *  repeats a number: what `nameOf` tells rows apart by, and which one of the
 *  rows with that name it is. */
function rowKey<T>(rows: T[], i: number, nameOf: (row: T) => string): string {
  const name = nameOf(rows[i]);
  return `${name}-${rows.slice(0, i).filter((row) => nameOf(row) === name).length}`;
}

function Section({ icon: Icon, title, hint, hidden, children }: { icon: React.ComponentType<{ className?: string }>; title: string; hint: string; hidden?: boolean; children: React.ReactNode }) {
  return (
    <section className="mt-10" hidden={hidden}>
      <div className="mb-3 flex items-center gap-2">
        <Icon className="size-4 text-brand-text" />
        <h2 className="text-sm font-semibold uppercase tracking-[0.16em] text-muted">{title}</h2>
        <span className="text-xs text-faint">· {hint}</span>
      </div>
      {children}
    </section>
  );
}
