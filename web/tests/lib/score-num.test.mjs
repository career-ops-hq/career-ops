// The web app's score-cell parser, compared with the core's parseScore so the
// two cannot drift. A fullwidth score (a CJK keyboard, or a paste from Word)
// used to read as the plain 5 after the slash.
//
// Run:  node --test tests/lib/score-num.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { applyLineLabel, scoreNum } from "../../src/lib/report-sections.mjs";
import { computeProgressMetrics } from "../../src/lib/analytics-metrics.mjs";
import { scoreCell } from "../../src/lib/pipeline-legend.mjs";
import { sortRows } from "../../src/lib/core/pipeline-sort.mjs";
import { parseScore } from "../../../tracker-parse.mjs";

const SCORED = [
  ["4.2/5", 4.2],
  ["4,2/5", 4.2],
  ["**4.2/5**", 4.2],
  ["**4**.2/5", 4.2],
  ["4.2 / 5", 4.2],
  ["4/5", 4],
  ["４．２/5", 4.2],
  ["４，２/5", 4.2],
  ["**４．２/５**", 4.2],
  ["４．２／５", 4.2],
  ["４/5", 4],
  ["４.２/5", 4.2],
  ["４.2/5", 4.2],
  ["4．2/5", 4.2],
  ["０．９/5", 0.9],
  ["１．６/5", 1.6],
  ["３．７/5", 3.7],
  ["２．８/5", 2.8],
  ["４．５/5", 4.5],
];

test("a score cell reads as the number in front of the slash, as in the core", () => {
  for (const [cell, expected] of SCORED) {
    assert.equal(scoreNum(cell), expected, `web: ${cell}`);
    assert.equal(parseScore(cell), expected, `core: ${cell}`);
  }
});

test("a cell without a score is NaN in the web app and 0 in the core", () => {
  for (const cell of ["", "N/A", "DUP", "-", "—", "B+", "Ｎ／Ａ", null, undefined]) {
    assert.ok(Number.isNaN(scoreNum(cell)), `web: ${cell}`);
    assert.equal(parseScore(cell), 0, `core: ${cell}`);
  }
});

test("characters that only look like digits are not converted", () => {
  for (const cell of ["④", "⁴", "四", "Ａ"]) {
    assert.ok(Number.isNaN(scoreNum(cell)), `web: ${cell}`);
    assert.equal(parseScore(cell), 0, `core: ${cell}`);
  }
});

test("a low fullwidth score is below the apply line, not Recommended", () => {
  assert.equal(applyLineLabel("２．１/5"), "Below the apply line");
  assert.equal(applyLineLabel("４．２/5"), "Recommended");
});

test("the Pipeline table shows a fully fullwidth cell as typed, not as No score", () => {
  assert.deepEqual(scoreCell("４．２／５"), { scored: true, text: "４．２／５" });
});

test("Progress averages a fullwidth and a decimal-comma score as typed", () => {
  const metrics = computeProgressMetrics([
    { status: "Evaluated", score: "３．０/5" },
    { status: "Evaluated", score: "4,5/5" },
  ]);
  assert.equal(metrics.avgScore, 3.75);
  assert.equal(metrics.topScore, 4.5);
});

test("sorting by score places a fullwidth score by its value and keeps the cell as typed", () => {
  const cells = ["4.1/5", "２．１/5", "４.２/5"];
  const rows = cells.map((score, i) => ({ n: String(i + 1), score }));
  const sorted = sortRows(rows, { key: "score", dir: -1 }, scoreNum);
  assert.deepEqual(sorted.map((r) => r.score), ["４.２/5", "4.1/5", "２．１/5"]);
  assert.deepEqual(rows.map((r) => r.score), cells);
});
