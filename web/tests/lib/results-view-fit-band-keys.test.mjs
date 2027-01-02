import test from "node:test";
import assert from "node:assert/strict";
import { countBands, availableSortKeys, applyResultsView } from "../../src/lib/results-view.mjs";

test("countBands ignores prototype keys as fit bands", () => {
  const offers = [
    { title: "A", company: "X", fit: { band: "toString" } },
    { title: "B", company: "Y", fit: { band: "constructor" } },
  ];
  assert.deepEqual(countBands(offers), { strong: 0, related: 0, weak: 0 });
});

test("availableSortKeys does not enable Fit for a prototype band", () => {
  const offers = [{ title: "A", company: "X", fit: { band: "toString" } }];
  assert.deepEqual(availableSortKeys(offers), ["fresh", "title", "company"]);
});

test("applyResultsView sorts a prototype band as having no fit band", () => {
  const offers = [
    { title: "NoBand", company: "A", fit: { band: "toString" } },
    { title: "Weak", company: "B", fit: { band: "weak" } },
  ];
  const sorted = applyResultsView(offers, { sort: [{ key: "fit", dir: "desc" }] });
  assert.deepEqual(sorted.map((o) => o.title), ["Weak", "NoBand"]);
});
