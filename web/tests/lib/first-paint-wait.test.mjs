import assert from "node:assert/strict";
import { test } from "node:test";
import { firstPaintWaitMs } from "../../src/lib/first-paint-wait.mjs";

test("first-paint wait keeps the default unless the env names a non-negative integer", () => {
  assert.equal(firstPaintWaitMs(150, {}), 150);
  assert.equal(firstPaintWaitMs(150, { CAREER_OPS_WEB_FIRST_PAINT_WAIT_MS: "0" }), 0);
  assert.equal(firstPaintWaitMs(150, { CAREER_OPS_WEB_FIRST_PAINT_WAIT_MS: " 400 " }), 400);
  for (const bad of ["", "-1", "1.5", "soon"]) {
    assert.equal(firstPaintWaitMs(150, { CAREER_OPS_WEB_FIRST_PAINT_WAIT_MS: bad }), 150, bad);
  }
});
