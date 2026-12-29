import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { RECENCY, recencyOptions } from "../../src/lib/recency.mjs";
import { buildScanCommand } from "../../scripts/scheduled-jobs-runner.mjs";

const read = (file) => readFileSync(new URL(`../../src/components/${file}`, import.meta.url), "utf8");
const labels = (sinceDays) => recencyOptions(sinceDays).map((option) => option.label);

test("a window with a button keeps the usual choices", () => {
  assert.deepEqual(labels(7), ["24h", "3d", "7d", "14d", "30d"]);
  assert.equal(recencyOptions(1), RECENCY);
});

test("a window with no button gets its own, in order", () => {
  assert.deepEqual(labels(2), ["24h", "2d", "3d", "7d", "14d", "30d"]);
  assert.deepEqual(labels(60), ["24h", "3d", "7d", "14d", "30d", "60d"]);
  assert.equal(RECENCY.length, 5);
});

test("a broken window adds no button", () => {
  for (const value of [undefined, null, NaN, 0, -2, 1.5, "2"]) assert.equal(recencyOptions(value), RECENCY);
});

test("the scheduled dialogs hide what the scan does not read", () => {
  const base = { sinceDays: 2, ats: ["lever"], limitPerAts: 50 };
  const args = (engine, filters) => buildScanCommand({ engine, filters }).args;
  // The reason to hide them: a saved-company scan ignores Sources and Scan depth, no scan reads the preset.
  assert.deepEqual(args("portals", base), args("portals", { sinceDays: 2 }));
  assert.notDeepEqual(args("full", base), args("full", { sinceDays: 2 }));
  assert.deepEqual(args("full", { ...base, preset: "china-employers" }), args("full", base));
  for (const file of ["create-job-modal.tsx", "edit-job-modal.tsx"]) {
    assert.match(read(`scheduled-scans/${file}`), /<FilterBuilder [^>]*hidePreset hideSourceControls=\{engine === "portals"\}/);
  }
  assert.doesNotMatch(read("explore/explorer-view.tsx"), /hidePreset|hideSourceControls/);
});
