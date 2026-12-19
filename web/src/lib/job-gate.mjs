import { classifyEvaluationGate, EVALUATION_GATE_REASONS, legacyLowFitGate, stripEvaluationGate } from "./evaluation-gate.mjs";

/** @typedef {{ reason: (typeof EVALUATION_GATE_REASONS)[number], message: string, confirmationRequired: boolean, legacy?: boolean }} JobGate */

const MISSING_REPORT = /^This evaluation didn't produce a report to save, so it isn't in your tracker — re-run it to verify\.\s*\(The agent emitted no <<report-md>> envelope, so there is no report to save\.\)$/;
const CLEAN_MISSING_REPORT = "This evaluation didn't produce a report, so it isn't in your tracker. To see why, read the steps listed above and the Output section below.";
const OTHER_FAILURE = /connection (?:error|ended)|interrupted|timed? out|timeout|selected model is at capacity|no cli configured|(?:cli|worker|process) (?:failed|exited)|^codex:\s|^error:/i;

/** The old error is deliberately retained in storage; this only identifies its exact wording. */
export function isLegacyMissingReportMessage(message) {
  return typeof message === "string" && MISSING_REPORT.test(message);
}

/**
 * A current server-confirmed stop, or conservative review context for an old
 * missing-report error. Legacy history cannot establish the CLI exit status:
 * never turn it into completed work or fabricate a score/report number.
 * @param {object} job
 * @returns {JobGate | null}
 */
export function evaluationGateForJob(job) {
  if (!job || job.kind !== "evaluate" || job.reportN != null || job.result?.score != null) return null;
  if (job.status === "gated") {
    const gate = job.gate;
    if (!gate || !EVALUATION_GATE_REASONS.includes(gate.reason)
        || typeof gate.message !== "string" || !gate.message.trim()
        || typeof gate.confirmationRequired !== "boolean") return null;
    return { reason: gate.reason, message: gate.message, confirmationRequired: gate.confirmationRequired };
  }
  if (job.status !== "error" || !Array.isArray(job.steps)) return null;
  const last = job.steps.at(-1);
  if (last?.kind !== "status" || typeof last.label !== "string") return null;
  if (job.steps.slice(0, -1).some(step => step?.kind === "status" && OTHER_FAILURE.test(String(step.label || "")))) return null;
  if (last.label.startsWith(CLEAN_MISSING_REPORT)) {
    return legacyLowFitGate(job.text) ?? null;
  }
  if (!isLegacyMissingReportMessage(last.label)) return null;
  const gate = classifyEvaluationGate(job.text);
  return gate ? { ...gate, legacy: true } : null;
}

/** The presentation label never asserts that an unscored gate saved a report. */
export function jobStateLabel(job) {
  const gate = evaluationGateForJob(job);
  if (gate?.reason === "low_fit") return "Skipped";
  if (gate || job?.status === "gated") return "Needs review";
  return job?.status === "done" ? "Completed" : job?.status === "error" ? "Failed" : "Running";
}

export function evaluationNeedsReview(job) {
  const gate = evaluationGateForJob(job);
  return gate ? gate.reason !== "low_fit" : job?.status === "gated";
}

/** Retain the exact stored output; hide only a validated machine status block in the primary view. */
export function jobOutputForDisplay(job) {
  const text = typeof job?.text === "string" ? job.text : "";
  return stripEvaluationGate(text);
}

/** Clear finished removes completed and failed workers, never a running one or a "Needs review" stop whose reason is stored nowhere else. */
export function isClearableJob(job) {
  return job.status !== "running" && !evaluationNeedsReview(job);
}
