// A tracker row with no usable n (blank, null or missing) must not sort as
// row 0. sortRows()'s tracker ordering relies on compareTrackerNumbers()
// yielding NaN for such a row so it stays out of the numbered order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sortRows } from "../../../src/lib/core/pipeline-sort.mjs";
import { compareTrackerNumbers } from "../../../src/lib/pipeline-sort.mjs";

const scoreOf = (cell) => {
  const m = /^(\d+(?:\.\d+)?)\/5$/.exec(String(cell ?? "").trim());
  return m ? Number(m[1]) : NaN;
};

test("compareTrackerNumbers yields NaN for a blank or missing row number", () => {
  assert.ok(Number.isNaN(compareTrackerNumbers({ n: "" }, { n: "3" })));
  assert.ok(Number.isNaN(compareTrackerNumbers({ n: null }, { n: "3" })));
  assert.ok(Number.isNaN(compareTrackerNumbers({ n: "  " }, { n: "3" })));
  assert.ok(Number.isNaN(compareTrackerNumbers({}, { n: "3" })));
  assert.equal(compareTrackerNumbers({ n: "2" }, { n: "10" }), -8);
});

test("sorting by tracker leaves a blank row where it was instead of sorting it as row 0", () => {
  const rows = [
    { n: "2", company: "B", score: "4.0/5" },
    { n: "", company: "Blank", score: "4.0/5" },
  ];
  const asc = sortRows(rows, { key: "tracker", dir: 1 }, scoreOf).map((r) => r.n);
  assert.deepEqual(asc, ["2", ""]);
});

test("sorting by tracker orders numbered rows across a blank row, leaving the blank in place", () => {
  const blankBetween = [
    { n: "2", company: "B", score: "4.0/5" },
    { n: "", company: "Blank", score: "4.0/5" },
    { n: "3", company: "C", score: "4.0/5" },
  ];
  const desc = sortRows(blankBetween, { key: "tracker", dir: -1 }, scoreOf).map((r) => r.n);
  assert.deepEqual(desc, ["3", "", "2"]);

  const reverse = [
    { n: "3", company: "C", score: "4.0/5" },
    { n: "", company: "Blank", score: "4.0/5" },
    { n: "2", company: "B", score: "4.0/5" },
  ];
  const asc = sortRows(reverse, { key: "tracker", dir: 1 }, scoreOf).map((r) => r.n);
  assert.deepEqual(asc, ["2", "", "3"]);
});
