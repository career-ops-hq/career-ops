import { readApplications, readInbox, requestReportReader, doctorState, withCloseDates, readAwaitingAges, readStaleThreshold } from "@/lib/career-ops";
import { pickAwaitingDecision, pickApplyNext, includeApplyTarget, localDay, rowKeys, sharesNumber } from "@/lib/home/awaiting.mjs";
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
import { TodayDashboard } from "@/components/home/today-dashboard";

export const dynamic = "force-dynamic"; // always read fresh local files at request time (never at build — CI has no user data)

export default async function Home() {
  // Pipeline already joins scan-history closes_at. Today has to as well, or
  // Apply next can name a posting that closed.
  const snapshot = { applications: await withCloseDates(readApplications()), inbox: readInbox() };
  const { phase, onboardingNeeded } = doctorState(snapshot);
  // First run (truly empty install): the CV-upload takeover IS the home — value
  // before commitment. The full dashboard returns once they have a CV or any data.
  if (showFirstRunHome(phase, snapshot.inbox.length)) return <FirstRunHome />;

  const { inbox, applications } = todaySnapshot(snapshot, scoreNum);
  // What is read for one job is kept under its row, never under its number: a
  // tracker can hold a number twice, and the second job is not the first.
  const keyOf = rowKeys(applications);
  const reasons: Record<string, CardReason> = {};
  const legitimacy: Record<string, string> = {};
  const postingUrls: Record<string, string> = {};
  const readReport = requestReportReader();
  const loaded = new Map<string, { reason: CardReason | null; legitimacy: string; reportUrl: string; reportFile: string | null }>();
  const readApp = (app: (typeof applications)[number]) => {
    const hit = loaded.get(keyOf(app));
    if (hit) return hit;
    const report = readReport(app);
    const content = report?.content ?? "";
    const parsed = parseReport(content);
    const entry = {
      reason: cardReason(content),
      legitimacy: parsed.legitimacy ?? "",
      reportUrl: parsed.fields.find((field) => field.label === "URL")?.value ?? "",
      reportFile: report?.file ?? null,
    };
    loaded.set(keyOf(app), entry);
    return entry;
  };
  // One calendar day for the server and the browser. A second local day, after
  // midnight or in another time zone, can drop the target and then miss the
  // next open Apply, because only these rows carry a decision.
  const applyDay = localDay();
  // A broken portals.yml still renders the page with the default threshold,
  // and the dashboard says what is wrong (a missing file is not reported).
  const stale = readStaleThreshold();
  const ages = await readAwaitingAges(applications, applyDay, (app) => applyPostingUrl(readApp(app).reportUrl, app.url, app.applyLink), stale.days, keyOf);
  const shown = pickAwaitingDecision(applications, scoreNum, 6, (app) => ages[keyOf(app)]?.open.state === "closed");
  const applyTarget = pickApplyNext(
    applications,
    scoreNum,
    (app) => (ages[keyOf(app)]?.open.state === "closed" ? "" : readApp(app).reason?.decision ?? ""),
    (app) => readApp(app).legitimacy,
    applyDay,
  );
  const awaiting = includeApplyTarget(shown, applyTarget);
  for (const app of awaiting) {
    const entry = readApp(app);
    if (entry.reason) reasons[keyOf(app)] = entry.reason;
    if (entry.legitimacy) legitimacy[keyOf(app)] = entry.legitimacy;
    postingUrls[keyOf(app)] = applyPostingUrl(entry.reportUrl, app.url, app.applyLink);
  }
  const disks = await readCvDiskForRows(
    awaiting.map((app) => ({
      n: app.n,
      key: keyOf(app),
      company: app.company,
      trackerMarked: (app.pdf ?? "").includes("✅"),
      // An empty report cell still has a file such as 7-fixture.md. The report
      // number is on that filename, the same read the report page uses.
      reportNumber: reportNumberFor(app.n, app, readApp(app).reportFile),
    })),
  );
  const applyFacts: Record<string, { pdfOnDisk: boolean; postingUrl: string; sharedNumber: boolean }> = {};
  for (const app of awaiting) {
    // Every tracker row counts, not only the scored ones on this page: the
    // form reader takes the first row with the number, whatever its status.
    applyFacts[keyOf(app)] = { pdfOnDisk: disks[keyOf(app)]?.applyPdfReady ?? false, postingUrl: postingUrls[keyOf(app)] ?? "", sharedNumber: sharesNumber(snapshot.applications, app) };
  }
  // Established / in-between: the dual-loop retention dashboard. Show the setup
  // banner whenever ANY prereq is missing (mirrors the core doctor.mjs), so a
  // portals-missing user is nudged rather than told "all caught up".
  // Once there is a tracker or an inbox, that work leads. Setup stays on the
  // page, under the queue, until the profile panel is complete.
  const dashboard = (
    <TodayDashboard applications={applications} reasons={reasons} legitimacy={legitimacy} inbox={inbox} inBetween={phase === "in-between"} applyFacts={applyFacts} ages={ages} staleConfigError={stale.error} applyDay={applyDay} />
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
