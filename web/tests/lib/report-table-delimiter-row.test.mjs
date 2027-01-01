import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePipeTable } from "../../src/lib/report-tables.mjs";

test("parsePipeTable reads a GFM delimiter row with one hyphen per cell", () => {
  const parsed = parsePipeTable("| Fit | Evidence |\n| - | - |\n| Strong | CV |");
  assert.ok(parsed);
  assert.deepEqual(parsed.header, ["Fit", "Evidence"]);
  assert.deepEqual(parsed.rows, [["Strong", "CV"]]);
});

test("parsePipeTable reads a GFM delimiter row with two hyphens per cell", () => {
  const parsed = parsePipeTable("| Fit | Evidence |\n|--|--|\n| Strong | CV |");
  assert.ok(parsed);
  assert.deepEqual(parsed.rows, [["Strong", "CV"]]);
});

test("parsePipeTable keeps alignment colons on a short delimiter row", () => {
  const parsed = parsePipeTable("| A | B | C |\n|:-|-:|:-:|\n| 1 | 2 | 3 |");
  assert.ok(parsed);
  assert.deepEqual(parsed.rows, [["1", "2", "3"]]);
});

test("parsePipeTable still does not treat a text row as the delimiter", () => {
  const parsed = parsePipeTable("| Fit | Evidence |\n| - not a delimiter | CV |\n| Strong | CV |");
  assert.ok(parsed);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0][0], "- not a delimiter");
});
