import test from "node:test";
import assert from "node:assert/strict";
import { MAX_RUN_OUTPUT_CHARS, boundedOutput, oneLine } from "../../src/lib/run-log-format.mjs";

test("oneLine folds every kind of line break into one space and trims", () => {
  assert.equal(oneLine("Fictional role\n## Output\r\nforged"), "Fictional role ## Output forged");
  assert.equal(oneLine("a\u2028b\u2029c\r\rd"), "a b c d");
  assert.equal(oneLine("  padded\n"), "padded");
});

test("oneLine writes missing values as empty and other values as text", () => {
  assert.equal(oneLine(undefined), "");
  assert.equal(oneLine(null), "");
  assert.equal(oneLine(4.1), "4.1");
  assert.equal(oneLine(false), "false");
});

test("boundedOutput keeps output up to the cap as it is", () => {
  const exact = "x".repeat(MAX_RUN_OUTPUT_CHARS);
  assert.equal(boundedOutput(exact), exact);
  assert.equal(boundedOutput("Verdict: 4.1/5"), "Verdict: 4.1/5");
});

test("boundedOutput keeps the end of a longer output and says it cut the start", () => {
  const output = "early\n".repeat(20_000) + "Verdict: 4.1/5";
  const bounded = boundedOutput(output);
  assert.ok(bounded.startsWith("[earlier output truncated]\n"));
  assert.equal(bounded.length, "[earlier output truncated]\n".length + MAX_RUN_OUTPUT_CHARS);
  assert.ok(bounded.endsWith("Verdict: 4.1/5"));
});

test("boundedOutput treats anything but a string as no output", () => {
  assert.equal(boundedOutput(undefined), "");
  assert.equal(boundedOutput({ text: "x" }), "");
  assert.equal(boundedOutput(42), "");
});
