import assert from "node:assert/strict";
import test from "node:test";

import "../helpers/web-ts-alias-loader.mjs";

const { dispatch } = await import("../../src/app/actions/registry.ts");

function context(inbox = []) {
  const started = [];
  return {
    started,
    ctx: {
      push() {},
      replace() {},
      startJob(opts) {
        started.push(opts);
        return `job-${started.length}`;
      },
      inbox,
      applications: [],
      jobForUrl() {},
      rememberFact() {},
      writeStatus() {},
      setApplyField() {},
      startApply() {},
    },
  };
}

test("archivePostings starts the deterministic archive job at once", () => {
  const { ctx, started } = context();
  const result = dispatch("archivePostings", {}, ctx);

  assert.equal(result.status, "done");
  assert.deepEqual(started.map((s) => s.kind), ["archive"]);
});

test("backfillScores with nothing pending is ignored and starts no worker", () => {
  const { ctx, started } = context([{ company: "Acme", role: "Engineer", url: "https://example.test/1", done: true }]);
  const result = dispatch("backfillScores", {}, ctx);

  assert.equal(result.status, "ignored");
  assert.equal(started.length, 0);
});

test("backfillScores waits for a confirm, then starts one evaluate per pending role", () => {
  const inbox = [1, 2].map((n) => ({ company: "Acme", role: `Engineer ${n}`, url: `https://example.test/${n}`, done: false }));
  const { ctx, started } = context(inbox);
  const result = dispatch("backfillScores", {}, ctx);

  assert.equal(result.status, "confirm");
  assert.equal(started.length, 0, "no paid worker starts before confirmation");
  result.run();
  assert.deepEqual(started.map((s) => s.kind), ["evaluate", "evaluate"]);
});

test("cvReview is gated and runs the ATS scan before the review pass", () => {
  const { ctx, started } = context();
  const result = dispatch("cvReview", {}, ctx);

  assert.equal(result.status, "confirm");
  assert.equal(started.length, 0);
  result.run();
  assert.deepEqual(started.map((s) => s.kind), ["cv-ats", "cv-review"]);
});

test("linkedinReview is gated and starts no worker until confirmed", () => {
  const { ctx, started } = context();
  const result = dispatch("linkedinReview", {}, ctx);

  assert.equal(result.status, "confirm");
  assert.equal(started.length, 0, "no paid worker starts before confirmation");
  result.run();
  assert.deepEqual(started.map((s) => s.kind), ["linkedin-review"]);
});

test("inverse: a misspelled LinkedIn action id is rejected and starts no worker", () => {
  const { ctx, started } = context();
  const result = dispatch("linkedInReview", {}, ctx);

  assert.equal(result.status, "ignored");
  assert.equal(started.length, 0);
});

test("refresh starts the deterministic refresh job at once", () => {
  const { ctx, started } = context();
  const result = dispatch("refresh", {}, ctx);

  assert.equal(result.status, "done");
  assert.deepEqual(started.map((s) => s.kind), ["refresh"]);
});

test("compReport starts the deterministic comp-report job at once", () => {
  const { ctx, started } = context();
  const result = dispatch("compReport", {}, ctx);

  assert.equal(result.status, "done");
  assert.deepEqual(started.map((s) => s.kind), ["comp-report"]);
});

test("inverse: neither pay action asks for a confirm or spends tokens", () => {
  const { ctx } = context();
  for (const id of ["refresh", "compReport"]) {
    assert.notEqual(dispatch(id, {}, ctx).status, "confirm");
  }
});
