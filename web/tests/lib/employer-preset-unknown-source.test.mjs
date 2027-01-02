import assert from "node:assert/strict";
import test from "node:test";
import { employerOutcome } from "../../src/lib/employer-preset.mjs";

test("an unknown source id that is a prototype key is named by the id, not a function", () => {
  const done = employerOutcome([{ id: "constructor", state: "complete" }], 2);
  assert.equal(done.state, "complete");
  assert.equal(done.message, "Completed — 2 matches from constructor.");
  const none = employerOutcome([{ id: "constructor", state: "complete" }], 0);
  assert.equal(none.message, "No matches for this scan — constructor.");
});

test("a partial outcome names an unknown prototype-key source by its id in the problems too", () => {
  const partial = employerOutcome(
    [
      { id: "tencent", state: "complete" },
      { id: "constructor", state: "failed", reason: "timeout" },
    ],
    1,
  );
  assert.equal(partial.state, "partial");
  assert.equal(partial.message, "Partial / incomplete — 1 matches. constructor: timeout.");
});

test("known catalog labels still apply", () => {
  const done = employerOutcome([{ id: "tencent", state: "complete" }], 3);
  assert.equal(done.message, "Completed — 3 matches from Tencent / 腾讯.");
});
