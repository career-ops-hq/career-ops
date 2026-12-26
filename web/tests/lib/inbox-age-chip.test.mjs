import assert from "node:assert/strict";
import { test } from "node:test";
import { ageChipText } from "../../src/lib/inbox-age-chip.mjs";

const t = (s, v) => (v ? s.replace(/\{(\w+)\}/g, (_, k) => v[k]) : s);

test("a posting date reads as the age alone", () => {
  assert.equal(ageChipText(t, "3d ago", false), "3d ago");
});

test("a date borrowed from the scan reads as Found", () => {
  assert.equal(ageChipText(t, "today", true), "Found today");
});

test("a date borrowed from the scan is left out when the row already says when it was found", () => {
  assert.equal(ageChipText(t, "today", true, true), null);
  assert.equal(ageChipText(t, "today", true, false), "Found today");
  assert.equal(ageChipText(t, "3d ago", false, true), "3d ago", "a real posting age stays");
});

test("no age shows nothing", () => {
  assert.equal(ageChipText(t, "", true), null);
  assert.equal(ageChipText(t, null, false), null);
});
