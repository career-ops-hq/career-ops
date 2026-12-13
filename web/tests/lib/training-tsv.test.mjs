import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatTrainingTsvRow,
  normalizeTrainingStatus,
  parseTrainingTsv,
  sanitizeCell,
  TRAINING_TSV_HEADER,
} from "../../src/lib/training-tsv.mjs";

test("sanitizeCell strips tabs and line breaks", () => {
  assert.equal(sanitizeCell("CodeSignal\tPro\r\nTest"), "CodeSignal Pro Test");
  assert.equal(sanitizeCell("   ", "N/A"), "N/A");
  assert.equal(sanitizeCell(42, "fallback"), "fallback");
});

test("normalizeTrainingStatus enforces canonical status values", () => {
  assert.equal(normalizeTrainingStatus("Passed"), "Passed");
  assert.equal(normalizeTrainingStatus("In Progress"), "In Progress");
  assert.equal(normalizeTrainingStatus("Unknown"), "Completed");
});

test("parseTrainingTsv and formatTrainingTsvRow round-trip cleanly", () => {
  const row = formatTrainingTsvRow({
    date: "2026-12-04",
    platform: "HackerRank",
    subject: "Distributed Systems",
    score: "98%",
    status: "Passed",
    notes: "Solid latency answers",
  });
  const parsed = parseTrainingTsv(`${TRAINING_TSV_HEADER}\n${row}`);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].platform, "HackerRank");
  assert.equal(parsed[0].status, "Passed");
  assert.equal(parsed[0].score, "98%");
});
