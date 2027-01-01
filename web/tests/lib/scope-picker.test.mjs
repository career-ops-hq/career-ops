import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const picker = readFileSync(new URL("../../src/components/scheduled-scans/scope-picker.tsx", import.meta.url), "utf8");

test("the scope choices are one native radio group, so the arrow keys move between them", () => {
  assert.match(picker, /role="radiogroup" aria-label="Search scope"/);
  assert.match(picker, /type="radio"/);
  // One name per picker: two pickers on a page must not share a selection.
  assert.match(picker, /const name = useId\(\)/);
  assert.match(picker, /name=\{name\}/);
  assert.match(picker, /checked=\{value === scope\}/);
  assert.match(picker, /onChange=\{\(\) => onChange\(scope\)\}/);
  assert.match(picker, /has-\[:focus-visible\]:/);
  assert.doesNotMatch(picker, /role="radio"/);
});
