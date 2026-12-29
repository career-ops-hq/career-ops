import assert from "node:assert/strict";
import { test } from "node:test";
import { explicitSeniority } from "../../src/lib/seniority.mjs";

test("recognizes junior abbreviations including Jnr", () => {
  assert.equal(explicitSeniority("Junior Data Engineer"), "junior");
  assert.equal(explicitSeniority("Jr Data Engineer"), "junior");
  assert.equal(explicitSeniority("Jnr Data Engineer"), "junior");
});

test("recognizes senior abbreviations including Snr", () => {
  assert.equal(explicitSeniority("Senior Data Engineer"), "senior");
  assert.equal(explicitSeniority("Sr Data Engineer"), "senior");
  assert.equal(explicitSeniority("Snr Data Engineer"), "senior");
});

test("returns null for plain titles with no level word", () => {
  assert.equal(explicitSeniority("Data Engineer"), null);
});
