import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const view = readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");
const page = readFileSync(new URL("../../src/app/pipeline/page.tsx", import.meta.url), "utf8");

test("Pipeline sorts by pay and puts the pay column after score", () => {
  assert.match(view, /"role", "score", "pay", "status"/);
  assert.match(view, /\{ value: "pay:-1", label: "Pay, highest first" \}/);
});

test("rows with no pay sort last in both directions", () => {
  assert.match(view, /am == null \? \(bm == null \? 0 : 1\) : -1/);
  assert.match(view, /\(am - bm\) \* sortDir/);
});

test("the pay and pay-source filters read ?pay= and ?src= and count as filtering", () => {
  assert.match(view, /params\.get\("pay"\)/);
  assert.match(view, /sourceFilterKey\(params\.get\("src"\)\)/);
  assert.match(view, /payFilter != null \|\| srcFilter != null/);
  assert.match(view, /range == null \|\| range\.max < payFilter/);
});

test("the pay column is hidden on a phone and the page passes the profile floor", () => {
  assert.match(view, /k === "tracker" \|\| k === "role" \|\| k === "pay"\) && "max-sm:hidden"/);
  assert.match(page, /payFloor=\{profile\.floor\}/);
  assert.match(page, /payCurrency=\{profile\.currency\}/);
});

test("inverse: pay is not fetched by the server page", () => {
  assert.doesNotMatch(page, /fetch\("\/api\/comp"\)/);
  assert.match(view, /fetch\("\/api\/comp"\)/);
});
