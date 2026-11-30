import { ScheduledJobsView, type ScheduledJobsInitial } from "@/components/scheduled-jobs-view";
import { listScheduledJobs } from "@/lib/scheduled-jobs";
import { schedulerStatus, type SchedulerStatus } from "@/lib/scheduler-status";

export const dynamic = "force-dynamic";

// The same store GET /api/scheduled-jobs answers with, read for the first HTML
// so the stats and job cards paint with the page rather than after a client
// fetch. A read failure falls back to the view's own fetch and its error copy.
function readJobs(): ScheduledJobsInitial | undefined {
  try {
    const { jobs, runs } = listScheduledJobs();
    return { jobs, runs };
  } catch {
    return undefined;
  }
}

// The OS scheduler banner, read for the first HTML too so it does not push the
// list down after paint. It can shell out to launchctl/schtasks, so wait at most
// SCHEDULER_WAIT_MS; past that the view asks for it after paint, as before.
const SCHEDULER_WAIT_MS = 150;
async function readScheduler(): Promise<SchedulerStatus | undefined> {
  const status = schedulerStatus().catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, SCHEDULER_WAIT_MS, undefined);
  });
  try {
    return await Promise.race([status, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export default async function ScheduledScansPage() {
  return <ScheduledJobsView initial={readJobs()} initialScheduler={await readScheduler()} />;
}
