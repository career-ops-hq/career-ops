import assert from "node:assert/strict";
import { test } from "node:test";
import { rescoreState } from "../../src/lib/rescore-state.mjs";

const url = "https://jobs.fixture.example/1";
const job = (id, startedAt, status, extra) => ({ id, kind: "evaluate", input: url, status, startedAt, steps: [], text: "", ...extra });

test("a posting with no evaluate run of its own can be re-scored", () => {
  assert.deepEqual(rescoreState([], url), { kind: "idle" });
  const other = [job("a", 1, "running", { input: "https://jobs.fixture.example/2" }), job("b", 2, "running", { kind: "pdf" })];
  assert.deepEqual(rescoreState(other, url), { kind: "idle" });
});

test("a run in flight is opened, not started twice", () => {
  assert.deepEqual(rescoreState([job("new", 2, "running"), job("old", 1, "done")], url), { kind: "running", jobId: "new" });
});

test("a stopped run is opened for review", () => {
  const gate = { reason: "dealbreaker", message: "Check the location.", confirmationRequired: true };
  assert.deepEqual(rescoreState([job("stop", 1, "gated", { gate })], url), { kind: "review", jobId: "stop" });
});

test("the newest run decides, whatever the list order", () => {
  const gate = { reason: "dealbreaker", message: "Check the location.", confirmationRequired: true };
  assert.deepEqual(rescoreState([job("stop", 1, "gated", { gate }), job("later", 2, "done")], url), { kind: "idle" });
  assert.deepEqual(rescoreState([job("failed", 3, "error")], url), { kind: "idle" });
});
