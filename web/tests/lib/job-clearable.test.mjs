// "Clear finished" must not remove a "Needs review" stop: its reason is stored nowhere else (#8371).
//
// Run: npm test -- tests/lib/job-clearable.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { isClearableJob } from "../../src/lib/job-gate.mjs";

const gate = { reason: "dealbreaker", message: "The role requires on-site work.", confirmationRequired: true };

test("a running worker and a gated evaluation are kept", () => {
  assert.equal(isClearableJob({ id: "a", status: "running", steps: [] }), false);
  assert.equal(isClearableJob({ id: "b", kind: "evaluate", status: "gated", gate, steps: [] }), false);
});

test("completed and failed workers are cleared", () => {
  assert.equal(isClearableJob({ id: "c", kind: "evaluate", status: "done", reportN: 7, steps: [] }), true);
  assert.equal(isClearableJob({ id: "d", kind: "scan", status: "error", steps: [] }), true);
  assert.equal(isClearableJob({ id: "e", kind: "evaluate", status: "error", steps: [{ kind: "status", label: "Connection error", ts: 1 }] }), true);
});

test("a legacy missing-report error with a recognized gate stays, a plain connection error clears", () => {
  const label = "This evaluation didn't produce a report to save, so it isn't in your tracker \u2014 re-run it to verify. (The agent emitted no <<report-md>> envelope, so there is no report to save.)";
  const text = [
    "Stopped: the role requires on-site work.",
    "```yaml",
    "status: needs_confirmation",
    "reason: dealbreaker",
    "question: The role requires on-site work. Share if that is acceptable.",
    "```",
    "VERDICT: N/A/5",
  ].join("\n");
  const legacy = { id: "f", kind: "evaluate", status: "error", text, steps: [{ kind: "status", label, ts: 1 }] };
  assert.equal(isClearableJob(legacy), false);
  assert.equal(isClearableJob({ ...legacy, text: "no stop here" }), true);
});
