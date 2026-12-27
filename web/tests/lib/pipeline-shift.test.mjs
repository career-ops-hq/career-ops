import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SHIFT_FILTERS, shiftFilterFromParams, shiftFilterOn, shiftPasses } from "../../src/lib/pipeline-shift.mjs";
import { pipelineQuery } from "../../src/lib/pipeline-navigation.mjs";
import { trackerEmptyPresentation, trackerEmptyState } from "../../src/lib/tracker-empty-state.mjs";

const filter = (query) => shiftFilterFromParams(new URLSearchParams(query));
const row = (shiftClass, weekend, employment) => ({ shiftClass, weekend, employment, start: null, end: null, fte: null, raw: "" });
const NIGHT = row("night", "every 3rd", "FT");
const DAY = row("day", "none", "per diem");
const BLANK = row("not stated", "not stated", "not stated");

test("the filters offer the values of issue #8451", () => {
  assert.deepEqual(SHIFT_FILTERS.map(({ param, values }) => [param, values]), [
    ["shift", ["day", "evening", "night", "rotating", "not stated"]],
    ["weekend", ["none", "required", "every other", "every 3rd", "every 4th", "every 5th", "every 6th", "every 7th", "every 8th", "every 9th", "not stated"]],
    ["employment", ["FT", "PT", "per diem"]],
  ]);
});

test("the filter comes from the URL, and an unknown value is no filter", () => {
  assert.deepEqual(filter("shift=night&weekend=every+3rd&employment=per+diem"), { shift: "night", weekend: "every 3rd", employment: "per diem" });
  assert.deepEqual(filter("shift=graveyard&weekend=&employment=not+stated"), { shift: null, weekend: null, employment: null });
  assert.equal(shiftFilterOn(filter("")), false);
  assert.equal(shiftFilterOn(filter("weekend=none")), true);
});

test("with nothing picked every row stays, stated or not", () => {
  for (const shift of [NIGHT, DAY, BLANK, undefined]) assert.equal(shiftPasses(shift, filter("tab=ALL")), true);
});

test("a picked value keeps only the rows that state it", () => {
  assert.equal(shiftPasses(NIGHT, filter("shift=night")), true);
  assert.equal(shiftPasses(DAY, filter("shift=night")), false);
  assert.equal(shiftPasses(BLANK, filter("shift=night")), false);
  assert.equal(shiftPasses(DAY, filter("weekend=none")), true);
  assert.equal(shiftPasses(BLANK, filter("weekend=none")), false);
  assert.equal(shiftPasses(NIGHT, filter("employment=FT")), true);
  assert.equal(shiftPasses(undefined, filter("employment=FT")), false);
});

test("not stated finds the rows that state nothing, a report without the fields included", () => {
  assert.equal(shiftPasses(BLANK, filter("shift=not+stated")), true);
  assert.equal(shiftPasses(undefined, filter("shift=not+stated&weekend=not+stated")), true);
  assert.equal(shiftPasses(NIGHT, filter("shift=not+stated")), false);
});

test("picks combine", () => {
  assert.equal(shiftPasses(NIGHT, filter("shift=night&weekend=every+3rd&employment=FT")), true);
  assert.equal(shiftPasses(NIGHT, filter("shift=night&weekend=none")), false);
});

test("the filter survives the trip to a report and back", () => {
  const kept = new URLSearchParams(pipelineQuery("tab=ALL&shift=night&weekend=every+other&employment=PT"));
  assert.deepEqual(SHIFT_FILTERS.map(({ param }) => kept.get(param)), ["night", "every other", "PT"]);
});

test("an empty table names the shift filter and offers to clear it", () => {
  const facts = { tabLabel: "Applied", query: "", minScore: null, matchesInAll: 0, shiftFiltered: true };
  assert.deepEqual(trackerEmptyState(facts), { kind: "off-shift" });
  assert.deepEqual(trackerEmptyPresentation({ kind: "off-shift" }, facts), {
    heading: "No Applied applications match the shift filter",
    actions: [{ id: "clear-shift", label: "Clear shift filter" }],
  });
  assert.deepEqual(trackerEmptyPresentation({ kind: "off-shift" }, { ...facts, minScore: 4, maxCommute: 30 }), {
    heading: "No Applied applications within a 30 min commute at score 4.0 or higher match the shift filter",
    actions: [{ id: "clear-shift", label: "Clear shift filter" }, { id: "clear-commute", label: "Clear commute filter" }, { id: "clear-min", label: "Clear score filter" }],
  });
  const search = { ...facts, query: "zzz" };
  assert.deepEqual(trackerEmptyState(search), { kind: "no-match" });
  assert.deepEqual(trackerEmptyPresentation({ kind: "no-match" }, search), {
    heading: "No matches for “zzz” with the shift filter",
    actions: [{ id: "clear-search", label: "Clear search" }, { id: "clear-shift", label: "Clear shift filter" }],
  });
});

test("the Pipeline applies the filter to its rows and resets the window on a change", () => {
  const source = readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(!shiftPasses\(shifts\[r\.n\], shiftFilter\)\) return false;/);
  assert.match(source, /const filterKey = `[^`]*\$\{shiftKey\}/);
});

test("a search that misses the tab names the shift filter and offers to clear it", () => {
  const facts = { tabLabel: "Applied", query: "nurse", minScore: null, shiftFiltered: true };
  for (const [state, first] of [
    [{ kind: "elsewhere", count: 2 }, { id: "show-all", label: "Show 2 in All" }],
    [{ kind: "hidden-elsewhere", count: 1 }, { id: "show-hidden", label: "Show 1 hidden in All" }],
  ]) {
    assert.deepEqual(trackerEmptyPresentation(state, facts), {
      heading: "No matches for “nurse” in Applied with the shift filter",
      actions: [first, { id: "clear-search", label: "Clear search" }, { id: "clear-shift", label: "Clear shift filter" }],
    });
  }
});
