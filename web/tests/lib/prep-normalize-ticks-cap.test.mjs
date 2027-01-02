import test from "node:test";
import assert from "node:assert/strict";
import { normalizeProgress } from "../../src/lib/prep.mjs";

test("normalizeProgress keeps valid ticks after junk ones past the cap", () => {
  const ticks = {};
  for (let i = 0; i < 5000; i += 1) ticks[`junk-${i}`] = "not-a-boolean";
  ticks["output/acme::Interview prep"] = true;
  const out = normalizeProgress({ ticks });
  assert.equal(out.ticks["output/acme::Interview prep"], true);
  assert.equal(Object.keys(out.ticks).length, 1);
});
