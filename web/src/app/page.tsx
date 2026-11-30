import { readApplications, readInbox, requestReportReader, doctorState, withCloseDates, readAwaitingAges } from "@/lib/career-ops";
import { pickAwaitingDecision, pickApplyNext, includeApplyTarget, localDay } from "@/lib/home/awaiting.mjs";
import { cardReason } from "@/lib/machine-summary.mjs";
import type { CardReason } from "@/lib/machine-summary.mjs";
import { todaySnapshot } from "@/lib/home/today-snapshot.mjs";
import { homeLead, showFirstRunHome } from "@/lib/home/home-lead.mjs";
import { scoreNum, parseReport } from "@/lib/format";
import { reportNumberFor } from "@/lib/apply-checklist.mjs";
import { readCvDiskForRows } from "@/lib/read-cv-disk";
import { applyPostingUrl } from "@/lib/posting-url.mjs";
import { OnboardingBanner } from "@/components/onboarding-banner";
import { OnboardingProgress } from "@/components/home/onboarding-progress";
import { FirstRunHome } from "@/components/home/first-run-home";
import { TodayDashboard, type LoopResult } from "@/components/home/today-dashboard";
import { readFollowupsCadence } from "@/lib/followups-cadence";
import { readWhatsNew } from "@/lib/whats-new-read";
import { firstPaintWaitMs } from "@/lib/first-paint-wait.mjs";

export const dynamic = "force-dynamic"; // always read fresh local files at request time (never at build — CI has no user data)

// The follow-ups and fresh-matches loops, read for the first HTML too so their
// sections and the headline do not arrive after paint and push the page down.
// Same code and cache as /api/followups and /api/whats-new. The cadence run can
// shell out, so wait at most LOOP_WAIT_MS; past that the dashboard asks for it
// after paint, as before. The reads start before the reports are read; the
// wait counts from when the page is otherwise ready. A wait of 0
// (CAREER_OPS_WEB_FIRST_PAINT_WAIT_MS, lib/first-paint-wait.mjs) skips both reads.
const LOOP_WAIT_MS = 150;
function startLoop(read: () => Promise<{ status: number; body: unknown }>): Promise<LoopResult | undefined> {
  return read()
    .then(({ status, body }): LoopResult => ({ ok: status >= 200 && status < 300, body }))
    .catch(() => undefined);
}
async function settleLoops(loops: Promise<LoopResult | undefined>[], waitMs: number): Promise<(LoopResult | undefined)[]> {
  // Each loop that is ready by the deadline is kept, so one slow read does not drop the other.
  const settled: (LoopResult | undefined)[] = loops.map(() => undefined);
  loops.forEach((loop, i) => void loop.then((r) => { settled[i] = r; }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, waitMs, undefined);
  });
  try {
    return (await Promise.race([Promise.all(loops), timeout])) ?? [...settled];
  } finally {
    clearTimeout(timer);
  }
}

export default async function Home() {
  // Pipeline already joins scan-history closes_at. Today has to as well, or
  // Apply next can name a posting that closed.
  const snapshot = { applications: await withCloseDates(readApplications()), inbox: readInbox() };
  const { phase, onboardingNeeded } = doctorState(snapshot);
  // First run (truly empty install): the CV-upload takeover IS the home — value
  // before commitment. The full dashboard returns once they have a CV or any data.
  if (showFirstRunHome(phase, snapshot.inbox.length)) return <FirstRunHome />;

  // Started now, so they run while the reports below are read.
  const loopWaitMs = firstPaintWaitMs(LOOP_WAIT_MS);
  const loops = loopWaitMs === 0
    ? []
    : [startLoop(() => readFollowupsCadence(false)), startLoop(() => readWhatsNew(new URLSearchParams()))];
  const { inbox, applications } = todaySnapshot(snapshot, scoreNum);
  const reasons: Record<string, CardReason> = {};
  const legitimacy: Record<string, string> = {};
  const postingUrls: Record<string, string> = {};
  const readReport = requestReportReader();
  const loaded = new Map<string, { reason: CardReason | null; legitimacy: string; reportUrl: string; reportFile: string | null }>();
  const readApp = (app: (typeof applications)[number]) => {
    const hit = loaded.get(app.n);
    if (hit) return hit;
    // One unreadable report (a directory, a permissions error) costs that card
    // its reason, never the whole page: the report page shows the error itself.
    let report: ReturnType<typeof readReport> = null;
    try {
      report = readReport(app);
    } catch {
      report = null;
    }
    const content = report?.content ?? "";
    const parsed = parseReport(content);
    const entry = {
      reason: cardReason(content),
      legitimacy: parsed.legitimacy ?? "",
      reportUrl: parsed.fields.find((field) => field.label === "URL")?.value ?? "",
      reportFile: report?.file ?? null,
    };
    loaded.set(app.n, entry);
    return entry;
  };
  // One calendar day for the server and the browser. A second local day, after
  // midnight or in another time zone, can drop the target and then miss the
  // next open Apply, because only these rows carry a decision.
  const applyDay = localDay();
  const ages = await readAwaitingAges(applications, applyDay, (app) => applyPostingUrl(readApp(app).reportUrl, app.url, app.applyLink));
  const shown = pickAwaitingDecision(applications, scoreNum, 6, (app) => ages[app.n]?.open.state === "closed");
  const applyTarget = pickApplyNext(
    applications,
    scoreNum,
    (app) => (ages[app.n]?.open.state === "closed" ? "" : readApp(app).reason?.decision ?? ""),
    (app) => readApp(app).legitimacy,
    applyDay,
  );
  const awaiting = includeApplyTarget(shown, applyTarget);
  for (const app of awaiting) {
    const entry = readApp(app);
    if (entry.reason) reasons[app.n] = entry.reason;
    if (entry.legitimacy) legitimacy[app.n] = entry.legitimacy;
    postingUrls[app.n] = applyPostingUrl(entry.reportUrl, app.url, app.applyLink);
  }
  const disks = await readCvDiskForRows(
    awaiting.map((app) => ({
      n: app.n,
      company: app.company,
      trackerMarked: (app.pdf ?? "").includes("✅"),
      // An empty report cell still has a file such as 7-fixture.md. The report
      // number is on that filename, the same read the report page uses.
      reportNumber: reportNumberFor(app.n, app, readApp(app).reportFile),
    })),
  );
  const applyFacts: Record<string, { pdfOnDisk: boolean; postingUrl: string }> = {};
  for (const app of awaiting) {
    applyFacts[app.n] = { pdfOnDisk: disks[app.n]?.applyPdfReady ?? false, postingUrl: postingUrls[app.n] ?? "" };
  }
  // Established / in-between: the dual-loop retention dashboard. Show the setup
  // banner whenever ANY prereq is missing (mirrors the core doctor.mjs), so a
  // portals-missing user is nudged rather than told "all caught up".
  // Once there is a tracker or an inbox, that work leads. Setup stays on the
  // page, under the queue, until the profile panel is complete.
  const [initialFollowups, initialFresh] = loops.length ? await settleLoops(loops, loopWaitMs) : [];
  const dashboard = (
    <TodayDashboard applications={applications} reasons={reasons} legitimacy={legitimacy} inbox={inbox} inBetween={phase === "in-between"} applyFacts={applyFacts} ages={ages} applyDay={applyDay} initialFollowups={initialFollowups} initialFresh={initialFresh} />
  );
  const lead = homeLead(snapshot.applications.length > 0 || snapshot.inbox.length > 0);
  return (
    <>
      {lead === "queue" && dashboard}
      {onboardingNeeded && <OnboardingBanner />}
      {/* The growing-profile panel stays until every prerequisite AND every
          personalization section is theirs — it renders nothing once complete. */}
      <div className="mx-auto max-w-5xl px-6 pt-6">
        <OnboardingProgress />
      </div>
      {lead === "setup" && dashboard}
    </>
  );
}
