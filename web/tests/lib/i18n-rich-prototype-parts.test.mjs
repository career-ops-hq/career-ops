import { test } from "node:test";
import assert from "node:assert/strict";
import { applyRichParts } from "../../src/lib/i18n/rich-core.mjs";

const render = (text, parts) => applyRichParts(text, parts).join("");

test("rich parts keep names that collide with Object.prototype as literal text", () => {
  const parts = { b: (chunk) => `[${chunk}]`, count: "3" };
  assert.equal(render("{constructor}", parts), "{constructor}");
  assert.equal(render("<constructor>x</constructor>", parts), "<constructor>x</constructor>");
  assert.equal(render("{toString}", parts), "{toString}");
  assert.equal(render("a {valueOf} b", parts), "a {valueOf} b");
  assert.equal(render("meet <b>4.0</b> and {count}", parts), "meet [4.0] and 3");
});
