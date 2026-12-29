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

test("a run started from another spelling of the same link is found", () => {
  for (const input of [`${url}?utm_source=email`, `${url}/`, `${url}#apply`]) {
    assert.deepEqual(rescoreState([job("same", 1, "running", { input })], url), { kind: "running", jobId: "same" }, input);
    assert.deepEqual(rescoreState([job("same", 1, "running")], input), { kind: "running", jobId: "same" }, input);
  }
});

test("a parameter that names the posting keeps two postings apart", () => {
  const jobs = [job("other", 1, "running", { input: "https://jobs.fixture.example/apply?gh_jid=2" })];
  assert.deepEqual(rescoreState(jobs, "https://jobs.fixture.example/apply?gh_jid=1"), { kind: "idle" });
});

test("values without a posting key only match themselves", () => {
  assert.deepEqual(rescoreState([job("text", 1, "running", { input: "pasted text" })], "other text"), { kind: "idle" });
  assert.deepEqual(rescoreState([job("none", 1, "running", { input: undefined })], "other text"), { kind: "idle" });
});

test("a run for another job on the same # site does not count", () => {
  const link = (id) => `https://careers.acme.example/#/position/${id}`;
  const jobs = [job("other", 1, "running", { input: link(202) })];
  assert.deepEqual(rescoreState(jobs, link(101)), { kind: "idle" });
  assert.deepEqual(rescoreState(jobs, `${link(202)}/`), { kind: "running", jobId: "other" });
});
