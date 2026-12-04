import { Suspense } from "react";
import { careerOpsRoot, pdfReadyReportNumbers, pipelineSummary, readAwaitingAges, readInboxAges, readTrackerShape, readTriageProfile, requestReportReader, withAppliedDates, withCloseDates, type InboxJob } from "@/lib/career-ops";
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

export const dynamic = "force-dynamic"; // always read fresh local files

// Tracker tabs show the inbox only as a count, so they get the count and not
// the postings. The inbox is most of the page payload on a large pipeline.
export default async function PipelinePage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const { tab } = await searchParams;
  const onInbox = pipelineTab(tab) === "INBOX";
  const summary = pipelineSummary();
  const applications = await withAppliedDates(await withCloseDates(summary.applications));
  const { inbox } = summary;
  const pending = pendingInbox(inbox);
  const fitted = onInbox ? withInboxFit(pending) : null;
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
  const readReport = requestReportReader();
  const candidates = applications.filter((a) => hideableStatus(a.status));
  const ages = await readAwaitingAges(candidates, localDay(), (app) => {
    if (!openDecisionStatus(app.status)) return "";
    // One unreadable report must not take the whole list down: its row only loses the closed check.
    let content = "";
    try {
      content = readReport(app)?.content ?? "";
    } catch {
      // The report page shows the read error itself.
    }
    const reportUrl = parseReport(content).fields.find((field) => field.label === "URL")?.value ?? "";
    return applyPostingUrl(reportUrl, app.url, app.applyLink);
  });
  for (const app of candidates) {
    const reason = rowHiddenReason(app, ages[app.n]);
    if (reason) hiddenRows[app.n] = reason;
  }
  return (
    <Suspense>
      <PipelineView
        applications={applications}
        inboxAges={inboxAges}
        inbox={fitted ? fitted.jobs : null}
        inboxCount={pending.length}
        inboxFitError={fitted?.error ?? null}
        trackerShape={trackerShape}
        cvRows={cvRows}
        hiddenRows={hiddenRows}
        triage={onInbox ? readTriageProfile() : undefined}
        archivedKeys={archivedKeys}
        archiveError={archiveError}
      />
    </Suspense>
  );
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
