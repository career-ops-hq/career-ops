import assert from "node:assert/strict";
import test from "node:test";

import "../helpers/web-ts-alias-loader.mjs";

const { dispatch } = await import("../../src/app/actions/registry.ts");

const posting = (n) => ({ company: "Fixture Co", role: `Engineer ${n}`, url: `https://example.test/${n}`, done: false });
const gated = { id: "job-stopped", kind: "evaluate", status: "gated" };
const legacyGate = {
  id: "job-legacy-stopped",
  kind: "evaluate",
  status: "error",
  steps: [{ kind: "status", label: "This evaluation didn't produce a report to save, so it isn't in your tracker — re-run it to verify. (The agent emitted no <<report-md>> envelope, so there is no report to save.)" }],
  text: 'Stopped before Block A.\n\nneeds_confirmation: dealbreaker "location" - rerun with "evaluate anyway" to evaluate\n\nVERDICT: N/A/5 — The role requires residence outside the allowed location.',
};

function context(inbox, previous) {
  const started = [];
  return {
    started,
    ctx: {
      inbox,
      jobForUrl: (url) => previous.get(url),
      startJob({ input }) {
        started.push(input);
        return `job-${started.length}`;
      },
    },
  };
}

test("individual evaluation requests explain both current and legacy gates, including rerun requests", () => {
  const first = posting(1);
  for (const stopped of [gated, legacyGate]) {
    const { ctx, started } = context([first], new Map([[first.url, stopped]]));
    for (const rerun of [false, true]) {
      const result = dispatch("evaluate", { url: first.url, rerun }, ctx);
      assert.equal(result.status, "ignored");
      assert.match(result.note, /needs review/i);
    }
    assert.deepEqual(started, []);
  }
});

test("company evaluation excludes stopped and already-running postings while retrying real failures", () => {
  const [first, second, third, fourth] = [1, 2, 3, 4].map(posting);
  const { ctx, started } = context([first, second, third, fourth], new Map([
    [first.url, gated],
    [second.url, { kind: "evaluate", status: "running" }],
    [third.url, { kind: "evaluate", status: "error" }],
    [fourth.url, legacyGate],
  ]));
  const result = dispatch("evaluateCompany", { company: "Fixture Co", rerun: true }, ctx);
  assert.equal(result.status, "done");
  assert.deepEqual(started, [third.url]);
  assert.match(result.note, /2 Fixture Co postings need review/);
  assert.match(result.note, /1 Fixture Co evaluation is already running/);
});

test("a company whose only posting stopped at a gate is awaiting review", () => {
  const first = posting(1);
  const { ctx, started } = context([first], new Map([[first.url, gated]]));
  const result = dispatch("evaluateCompany", { company: "Fixture Co" }, ctx);
  assert.equal(result.status, "ignored");
  assert.match(result.note, /1 Fixture Co posting needs review/);
  assert.deepEqual(started, []);
});

test("company confirmation rechecks jobs that stopped while the card was open", () => {
  const first = posting(1);
  const second = posting(2);
  const previous = new Map();
  const { ctx, started } = context([first, second], previous);
  const result = dispatch("evaluateCompany", { company: "Fixture Co" }, ctx);
  assert.equal(result.status, "confirm");
  previous.set(first.url, gated);
  const confirmed = result.run();
  assert.deepEqual(started, [second.url]);
  assert.match(confirmed.note, /1 Fixture Co posting needs review/);
});

test("company confirmation reports current states without expanding the selected launch set", () => {
  const [first, second, third, fourth, fifth] = [1, 2, 3, 4, 5].map(posting);
  const running = { kind: "evaluate", status: "running" };
  const previous = new Map([[first.url, running], [fifth.url, gated]]);
  const { ctx, started } = context([first, second, third, fourth, fifth], previous);
  const result = dispatch("evaluateCompany", { company: "Fixture Co", max: 2 }, ctx);
  assert.equal(result.status, "confirm");
  previous.set(first.url, gated);
  previous.set(second.url, running);
  previous.delete(fifth.url);
  const start = ctx.startJob;
  ctx.startJob = (input) => {
    previous.set(input.input, running);
    return start(input);
  };
  const confirmed = result.run();
  assert.deepEqual(started, [third.url]);
  assert.match(confirmed.note, /1 Fixture Co posting needs review/);
  assert.match(confirmed.note, /1 Fixture Co evaluation is already running/);
});
