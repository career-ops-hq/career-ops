import { Suspense } from "react";
import { careerOpsRoot, linkedShiftReader, pdfReadyReportNumbers, pipelineSummary, readAwaitingAges, readCommuteIndex, readInboxAges, readTrackerShape, readTriageProfile, readLinkedReport, requestReportReader, withAppliedDates, withCloseDates, withPostingDates, type Application, type InboxJob } from "@/lib/career-ops";
import { parseReport } from "@/lib/format";
import { applyPostingUrl } from "@/lib/posting-url.mjs";
import { hideableStatus, openDecisionStatus, rowHiddenReason } from "@/lib/pipeline-freshness.mjs";
import { reportNumberFromCell } from "@/lib/apply/cv-selection.mjs";
import { readArchiveForView } from "@/lib/pipeline-archive.mjs";
import { pendingInbox } from "@/lib/inbox-pending.mjs";
import { PipelineView } from "@/components/pipeline-view";
import { pipelineTab } from "@/lib/pipeline-navigation.mjs";
import { scorePosting } from "@/lib/core/inbox-rank.mjs";
import { applyInboxFit, loadFitTargets } from "@/lib/inbox-fit-profile.mjs";
import { localDay } from "@/lib/home/awaiting.mjs";
import { COMMUTE_FILE, commuteByRow, type CommuteCell } from "@/lib/pipeline-commute.mjs";
import type { ShiftFields } from "@/lib/shift.mjs";
import { loadInboxEligibilityMatcher } from "@/lib/core/inbox-eligibility.mjs";
import { readPipelineHealth } from "@/lib/pipeline-health-server";
import { healthLine } from "@/lib/pipeline-health.mjs";

export const dynamic = "force-dynamic"; // always read fresh local files

// Tracker tabs show the inbox only as a count, so they get the count and not
// the postings. The inbox is most of the page payload on a large pipeline.
export default async function PipelinePage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const { tab } = await searchParams;
  const onInbox = pipelineTab(tab) === "INBOX";
  const summary = pipelineSummary();
  const reportUrlOf = reportUrlReader();
  const applications = await withPostingDates(await withAppliedDates(await withCloseDates(summary.applications)), linkedReportUrlOf);
  const { inbox } = summary;
  const pending = pendingInbox(inbox);
  const triage = onInbox ? readTriageProfile() : undefined;
  let eligibilityOf: ((location: string | undefined) => "ok" | "warn" | null) | null = null;
  if (onInbox && triage) {
    try {
      eligibilityOf = await loadInboxEligibilityMatcher(triage.authorizedRegions);
    } catch {
      // Fall back to client-side location hint if core helpers cannot be loaded.
    }
  }
  const fitted = onInbox ? withInboxFit(pending) : null;
  const inboxJobs = fitted && eligibilityOf
    ? fitted.jobs.map((job) => ({ ...job, eligibility: eligibilityOf(job.location) }))
    : fitted?.jobs ?? null;
  const trackerShape = readTrackerShape();
  const { keys: archivedKeys, error: archiveError } = readArchiveForView(careerOpsRoot());
  // Tracker row numbers whose tailored CV is indexed (data/pdf-index.tsv) AND on
  // disk; the tracker's own PDF emoji can drift from what output/ really holds.
  // Rows are keyed the way /api/cv-pdf?application= resolves them: through the
  // report cell, so a row with no resolvable report never gets a dead link.
  // Skipped on the inbox tab, which has no table.
  // One manifest read for the whole table, not one per row (#6974: per-row
  // lookups took 8 s on a 5,000-row tracker).
  const cvRows: string[] = [];
  if (!onInbox) {
    const rowReports = applications.flatMap((a) => {
      const report = reportNumberFromCell(a.report);
      return report !== null && report > 0 ? [{ n: a.n, report }] : [];
    });
    const ready = await pdfReadyReportNumbers(new Set(rowReports.map((r) => r.report)));
    for (const r of rowReports) if (ready.has(r.report)) cvRows.push(r.n);
  }
  const inboxAges = fitted ? await readInboxAges(fitted.jobs.map((job) => job.url), localDay()) : {};
  // Closed postings leave the tracker tabs by default. Only an open decision
  // has its report read for a posting URL; a Discarded or Skip row is closed by
  // its note or URL cell.
  // Read on INBOX too: the EVALUATED and ALL tab counts there must match what
  // opening those tabs lists.
  const hiddenRows: Record<string, string> = {};
  const candidates = applications.filter((a) => hideableStatus(a.status));
  const ages = await readAwaitingAges(candidates, localDay(), (app) => {
    if (!openDecisionStatus(app.status)) return "";
    return applyPostingUrl(reportUrlOf(app), app.url, app.applyLink);
  });
  for (const app of candidates) {
    const reason = rowHiddenReason(app, ages[app.n]);
    if (reason) hiddenRows[app.n] = reason;
  }
  // Drive times from the commute plugin's data/commute.tsv. No file means no
  // plugin: no column and no filter. A file that cannot be read is reported
  // above the table instead of taking the page down. The inbox has no table.
  let commute: Record<string, CommuteCell> | null = null;
  let commuteError: string | null = null;
  if (!onInbox) {
    try {
      const index = readCommuteIndex();
      if (index?.error) commuteError = index.error;
      else if (index) commute = commuteByRow(applications, index, reportUrlOf);
    } catch (err) {
      commuteError = `${COMMUTE_FILE} could not be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}), so drive times are not shown.`;
    }
  }
  // The shift each row's own report records. The inbox has no table.
  const shifts: Record<string, ShiftFields> = {};
  if (!onInbox) {
    const shiftOf = linkedShiftReader();
    for (const app of applications) {
      const shift = shiftOf(app);
      if (shift) shifts[app.n] = shift;
    }
  }
  const health = readPipelineHealth(pending.map((job) => job.url));
  return (
    <Suspense>
      <PipelineView
        health={healthLine(health, Date.now())}
        scoreStates={health.scoring.byUrl}
        scoringHealth={{ counts: health.scoring.counts, pendingUrls: [...new Set(pending.map((job) => job.url))], batchError: health.batchError, runnerError: health.runnerError }}
        applications={applications}
        inboxAges={inboxAges}
        inbox={inboxJobs}
        inboxCount={pending.length}
        skippedCount={health.scoring.counts.skipped}
        inboxFitError={fitted?.error ?? null}
        trackerShape={trackerShape}
        cvRows={cvRows}
        hiddenRows={hiddenRows}
        commute={commute}
        commuteError={commuteError}
        shifts={shifts}
        triage={triage}
        archivedKeys={archivedKeys}
        archiveError={archiveError}
      />
    </Suspense>
  );
}

/** The report's `**URL:**` field per tracker row, read once per row for both
 *  the closed-posting check and the commute join. "" when the row has no
 *  report or it cannot be read. */
function reportUrlReader(): (app: Application) => string {
  const readReport = requestReportReader();
  const urls = new Map<string, string>();
  return (app) => {
    const key = `${app.n}\0${app.report}`;
    let url = urls.get(key);
    if (url === undefined) {
      // One unreadable report must not take the whole list down: its row only loses the URL.
      let content = "";
      try {
        content = readReport(app)?.content ?? "";
      } catch {
        // The report page shows the read error itself.
      }
      url = parseReport(content).fields.find((field) => field.label === "URL")?.value ?? "";
      urls.set(key, url);
    }
    return url;
  };
}

/** The report URL for a row's own linked report only. Unlike reportUrlReader it
 *  never falls back to the report whose number equals the row's, which can
 *  belong to another role (#1733), so a row without a linked report stays
 *  undated. */
function linkedReportUrlOf(app: Application): string {
  let content: string | null = null;
  try {
    content = readLinkedReport(app);
  } catch {
    // One unreadable report only leaves its row undated.
  }
  return content ? (parseReport(content).fields.find((field) => field.label === "URL")?.value ?? "") : "";
}

function withInboxFit(jobs: InboxJob[]): { jobs: InboxJob[]; error: string | null } {
  return applyInboxFit(jobs, loadFitTargets, (job, targets) => ({
    ...job,
    fit: scorePosting({
      title: job.role,
      location: job.location ?? "",
      pay: job.compensation ?? "",
      rankStamp: job.rankStamp ?? null,
    }, targets),
  }));
}
