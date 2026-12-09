import { test } from "node:test";
import assert from "node:assert/strict";
import { canScoreInboxJob, inboxScoreTarget, skippableJobs } from "../../src/lib/inbox-score-target.mjs";

const base = { jobId: "job-1", running: false, score: null, reportN: null };

test("a stopped inbox evaluation cannot spend again and can still be skipped", () => {
  const posting = { url: "https://example.test/stopped" };
  const stopped = { ...base, needsReview: true };
  assert.equal(canScoreInboxJob(stopped), false);
  assert.equal(canScoreInboxJob({ ...base, running: true }), false);
  assert.equal(canScoreInboxJob({ ...base, reportN: 7 }), false);
  assert.equal(canScoreInboxJob(base), true, "a real failed run can retry");
  assert.equal(canScoreInboxJob(undefined), true, "a fresh posting can score");
  assert.deepEqual(skippableJobs([posting], new Map([[posting.url, stopped]])), [posting]);
});

test("an unscored row is not evaluated", () => {
  assert.deepEqual(inboxScoreTarget(undefined), { evaluated: false, href: null, showScore: false });
  assert.deepEqual(inboxScoreTarget(base), { evaluated: false, href: null, showScore: false });
});

test("a running evaluation stays on the worker log", () => {
  assert.deepEqual(inboxScoreTarget({ ...base, running: true, score: 4, reportN: 21 }), {
    evaluated: true,
    href: "/jobs/job-1",
    showScore: false,
  });
});

test("a finished score without a report stays on the worker log", () => {
  assert.deepEqual(inboxScoreTarget({ ...base, score: 4 }), {
    evaluated: true,
    href: "/jobs/job-1",
    showScore: true,
  });
});

test("a saved report opens the pipeline page", () => {
  assert.deepEqual(inboxScoreTarget({ ...base, score: 4.2, reportN: 21 }), {
    evaluated: true,
    href: "/pipeline/21",
    showScore: true,
  });
});

test("a saved report with no parsed score still opens the pipeline page", () => {
  assert.deepEqual(inboxScoreTarget({ ...base, reportN: 21 }), {
    evaluated: true,
    href: "/pipeline/21",
    showScore: false,
  });
});

test("a bulk skip leaves evaluated rows in place", () => {
  const jobs = [{ url: "https://jobs.example/new" }, { url: "https://jobs.example/scored" }, { url: "https://jobs.example/running" }];
  const scoreByUrl = new Map([
    ["https://jobs.example/scored", { ...base, score: 4.1, reportN: 7 }],
    ["https://jobs.example/running", { ...base, running: true }],
  ]);
  assert.deepEqual(skippableJobs(jobs, scoreByUrl), [{ url: "https://jobs.example/new" }]);
});
