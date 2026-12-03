import { test } from "node:test";
import assert from "node:assert/strict";
import { reserveHeightKey, shouldRelease } from "../../src/lib/reserve-height.mjs";

test("keys are banded by viewport width so phone and desktop heights stay apart", () => {
  assert.equal(reserveHeightKey("cli-list", 390), reserveHeightKey("cli-list", 400));
  assert.notEqual(reserveHeightKey("cli-list", 390), reserveHeightKey("cli-list", 1728));
  assert.notEqual(reserveHeightKey("a", 1728), reserveHeightKey("b", 1728));
  assert.match(reserveHeightKey("x", Number.NaN), /^co-reserve:x:0$/);
});

test("the reservation lifts once content reaches the reserved height", () => {
  assert.equal(shouldRelease(0, 0), true, "nothing reserved");
  assert.equal(shouldRelease(100, 600), false, "still loading");
  assert.equal(shouldRelease(599, 600), true, "within 2px");
  assert.equal(shouldRelease(800, 600), true, "grew past it");
});
