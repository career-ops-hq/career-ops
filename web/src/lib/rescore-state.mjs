import { evaluationNeedsReview } from "./job-gate.mjs";

/**
 * Whether the report page may start another evaluation of this posting. The
 * newest evaluate run decides: one in flight or stopped for review is opened
 * instead of paying for a second run, the same rule the assistant's `evaluate`
 * action follows. A finished or failed run never blocks.
 *
 * @template {{ id: string, kind?: string, input?: string, status?: string, startedAt: number }} J
 * @param {J[]} jobs
 * @param {string} url
 * @returns {{ kind: "running" | "review", jobId: string } | { kind: "idle" }}
 */
export function rescoreState(jobs, url) {
  let latest = null;
  for (const job of jobs) {
    if (job.kind !== "evaluate" || job.input !== url) continue;
    if (!latest || job.startedAt > latest.startedAt) latest = job;
  }
  if (!latest) return { kind: "idle" };
  if (evaluationNeedsReview(latest)) return { kind: "review", jobId: latest.id };
  if (latest.status === "running") return { kind: "running", jobId: latest.id };
  return { kind: "idle" };
}
