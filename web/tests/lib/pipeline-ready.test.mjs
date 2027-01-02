import assert from "node:assert/strict";
import test from "node:test";

import { pipelineWait } from "../../src/lib/pipeline-ready.mjs";

test("scoring the backlog waits for the pipeline to load and names a failed load", () => {
  assert.match(pipelineWait("backfillScores", { loaded: false, failed: false }), /Still loading/);
  assert.match(pipelineWait("backfillScores", { loaded: false, failed: true }), /Could not load/);
  assert.equal(pipelineWait("backfillScores", { loaded: true, failed: false }), null);
  // A later refetch that fails leaves the loaded snapshot usable.
  assert.equal(pipelineWait("backfillScores", { loaded: true, failed: true }), null);
});

test("actions that do not read the pipeline do not wait for it", () => {
  for (const id of ["archivePostings", "cvReview"]) assert.equal(pipelineWait(id, { loaded: false, failed: true }), null);
});
