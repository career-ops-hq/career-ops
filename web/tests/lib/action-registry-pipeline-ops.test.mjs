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

test("inverse: a misspelled action id is rejected and starts no worker", () => {
  const { ctx, started } = context();
  const result = dispatch("cvreview", {}, ctx);

  assert.equal(result.status, "ignored");
  assert.equal(started.length, 0);
});

const role = (n) => ({ company: "Acme", role: `Engineer ${n}`, url: `https://example.test/${n}`, done: false });

test("backfillScores scores a posting once when pipeline.md lists it twice", () => {
  const { ctx, started } = context([role(1), role(1)]);
  dispatch("backfillScores", {}, ctx).run();
  assert.equal(started.length, 1);
});

test("backfillScores skips an error job that is really a review gate", () => {
  const { ctx } = context([role(1)]);
  ctx.jobForUrl = () => ({ status: "gated" });
  assert.equal(dispatch("backfillScores", {}, ctx).status, "ignored");
});

test("backfillScores rechecks each posting when the confirm is accepted", () => {
  const { ctx, started } = context([role(1), role(2)]);
  const result = dispatch("backfillScores", {}, ctx);
  ctx.jobForUrl = (url) => (url.endsWith("/1") ? { status: "running" } : undefined);
  result.run();
  assert.deepEqual(started.map((s) => s.input), [role(2).url]);
});

test("a backfill that starts nothing says so instead of Started", async () => {
  const fs = await import("node:fs");
  const read = (file) => fs.readFileSync(new URL(`../../src/${file}`, import.meta.url), "utf8");
  assert.match(read("app/actions/registry.ts"), /if \(current\.length === 0\) return \{ jobIds: \[\], note: "Those roles are already being scored or are scored\. Nothing started\." \};/);
  assert.match(read("components/actions-panel.tsx"), /const info = await confirm\.run\(\);\s+setNote\(info\.note \?\? /);
});

test("archivePostings starts nothing while an archive run is still going", () => {
  const { ctx, started } = context();
  ctx.isRunning = (kind) => kind === "archive";
  const result = dispatch("archivePostings", {}, ctx);
  assert.equal(result.status, "ignored");
  assert.match(result.note, /already running/);
  assert.equal(started.length, 0, "a second run would save every PDF twice");
});

test("the backfill confirm card uses the shared batch spend wording", async () => {
  const { formatBatchSpendConfirmation } = await import("../../src/lib/run-cost-estimate.mjs");
  const estimate = { tokens: 120000, usd: 0.5 };
  const { ctx } = context([
    { url: "https://example.com/a", company: "Acme", role: "Engineer", state: "pending" },
    { url: "https://example.com/b", company: "Globex", role: "Analyst", state: "pending" },
  ]);
  ctx.estimateCost = () => estimate;
  const result = dispatch("backfillScores", {}, ctx);
  assert.equal(result.summary, formatBatchSpendConfirmation("Backfill scores for 2 pending roles", 2, estimate));
});

test("archive clicks before the jobs list updates launch only one worker", () => {
  const { ctx, started } = context();
  const archivePending = { current: false };
  const click = () => dispatch("archivePostings", {}, { ...ctx, archivePending });
  assert.equal(click().status, "done");
  assert.equal(click().status, "ignored");
  assert.equal(started.length, 1);
  archivePending.current = false;
  assert.equal(click().status, "done");
});
