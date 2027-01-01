// The portals.yml filter lists a scheduled scan falls back to when its list is
// left empty (#10742). The fallback itself lives in writeJobPortals()
// (web/scripts/scheduled-jobs-runner.mjs); this pins what the form shows to it.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as yaml from "js-yaml";
import {
  PORTALS_DEFAULTS_FIELDS,
  emptyListDefaults,
  portalsFilterDefaults,
} from "../../src/lib/portals-filter-defaults.mjs";
import { writeJobPortals } from "../../scripts/scheduled-jobs-runner.mjs";

const PORTALS_DOC = {
  title_filter: { positive: ["Engineer", "Developer"], negative: ["Intern"] },
  location_filter: {
    allow: ["Remote", "Toronto"],
    block: ["India"],
    block_hard: ["USA"],
    always_allow: ["Berlin"],
  },
};

const EMPTY_DEFAULTS = {
  positive: [],
  negative: [],
  negativeFull: [],
  hasTitleFilterFull: false,
  allow: [],
  block: [],
  blockHard: [],
  alwaysAllow: [],
};

test("portalsFilterDefaults reads each filter list portals.yml holds", () => {
  assert.deepEqual(portalsFilterDefaults(PORTALS_DOC), {
    positive: ["Engineer", "Developer"],
    negative: ["Intern"],
    negativeFull: [],
    hasTitleFilterFull: false,
    allow: ["Remote", "Toronto"],
    block: ["India"],
    blockHard: ["USA"],
    alwaysAllow: ["Berlin"],
  });
});

test("missing sections and junk entries read as empty, not as values", () => {
  assert.deepEqual(portalsFilterDefaults(null), EMPTY_DEFAULTS);
  assert.deepEqual(portalsFilterDefaults(undefined), EMPTY_DEFAULTS);
  assert.deepEqual(
    portalsFilterDefaults({ title_filter: { positive: ["Engineer", "", "  ", 7, null] } }).positive,
    ["Engineer"],
  );
  assert.deepEqual(portalsFilterDefaults({ location_filter: "Remote" }).allow, []);
  assert.deepEqual(portalsFilterDefaults({ title_filter: ["Engineer"] }).positive, []);
});

test("a list left empty in the job shows the portals.yml values it will use", () => {
  const defaults = portalsFilterDefaults(PORTALS_DOC);
  const filters = { positive: [], negative: [], allow: [], block: [], blockHard: [], alwaysAllow: [] };
  const rows = emptyListDefaults(filters, defaults, "full");
  assert.deepEqual(rows.map((row) => row.field), ["positive", "negative", "allow", "alwaysAllow", "block", "blockHard"]);
  const positive = rows.find((row) => row.field === "positive");
  assert.deepEqual(positive.values, ["Engineer", "Developer"]);
  assert.equal(positive.label, "Roles to find");
});

test("a list the job fills in does not show the portals.yml fallback", () => {
  const defaults = portalsFilterDefaults(PORTALS_DOC);
  const filters = { positive: ["Staff Engineer"], negative: [], allow: ["Remote"], block: [], blockHard: [], alwaysAllow: [] };
  const fields = emptyListDefaults(filters, defaults, "full").map((row) => row.field);
  assert.equal(fields.includes("positive"), false);
  assert.equal(fields.includes("allow"), false);
  assert.equal(fields.includes("negative"), true);
});

test("no portals.yml lists means nothing to show", () => {
  assert.deepEqual(emptyListDefaults({ positive: [] }, portalsFilterDefaults({})), []);
  assert.deepEqual(emptyListDefaults({ positive: [] }, null), []);
  assert.deepEqual(emptyListDefaults(null, portalsFilterDefaults(PORTALS_DOC)), emptyListDefaults({}, portalsFilterDefaults(PORTALS_DOC)));
});

test("a full scan uses title_filter_full.negative when portals.yml has one", () => {
  const defaults = portalsFilterDefaults({
    title_filter: { positive: ["Engineer"], negative: ["Intern"] },
    title_filter_full: { negative: ["Contractor"] },
  });
  const filters = { positive: [], negative: [] };
  const full = emptyListDefaults(filters, defaults, "full").find((row) => row.field === "negative");
  const portals = emptyListDefaults(filters, defaults, "portals").find((row) => row.field === "negative");
  assert.deepEqual(full.values, ["Contractor"]);
  assert.deepEqual(portals.values, ["Intern"]);
});

test("without title_filter_full the full scan falls back to title_filter.negative", () => {
  const defaults = portalsFilterDefaults(PORTALS_DOC);
  const full = emptyListDefaults({ negative: [] }, defaults, "full").find((row) => row.field === "negative");
  assert.deepEqual(full.values, ["Intern"]);
});

test("the fields shown are the job filter names the forms edit", () => {
  assert.deepEqual(
    PORTALS_DEFAULTS_FIELDS.map((entry) => entry.field),
    ["positive", "negative", "allow", "alwaysAllow", "block", "blockHard"],
  );
});

test("the shipped portals.example.yml has lists the form would show", () => {
  const yml = readFileSync(new URL("../../../templates/portals.example.yml", import.meta.url), "utf8");
  const defaults = portalsFilterDefaults(yaml.load(yml));
  assert.ok(defaults.positive.length > 0, "template should ship title_filter.positive");
  assert.ok(defaults.negative.length > 0, "template should ship title_filter.negative");
  const rows = emptyListDefaults({ positive: [] }, defaults, "full");
  assert.ok(rows.some((row) => row.field === "positive"));
});

// Parity with the runner (web/AGENTS.md rule 1): the lists the form shows are
// the lists writeJobPortals() really falls back to for a job that leaves its
// filters empty, for both engines.
test("an explicit empty title_filter_full.negative stays empty", () => {
  const defaults = portalsFilterDefaults({
    title_filter: { positive: ["Engineer"], negative: ["Intern"] },
    title_filter_full: { negative: [] },
  });
  assert.equal(defaults.hasTitleFilterFull, true);
  const full = emptyListDefaults({ negative: [] }, defaults, "full").find((row) => row.field === "negative");
  assert.equal(full, undefined);
  const portals = emptyListDefaults({ negative: [] }, defaults, "portals").find((row) => row.field === "negative");
  assert.deepEqual(portals.values, ["Intern"]);
});

test("parity: an explicit empty title_filter_full.negative stays empty in the overlay too", () => {
  const root = mkdtempSync(join(tmpdir(), "portals-filter-defaults-empty-"));
  try {
    writeFileSync(join(root, "portals.yml"), yaml.dump({
      title_filter: { positive: ["Engineer"], negative: ["Intern"] },
      title_filter_full: { negative: [] },
    }));
    const defaults = portalsFilterDefaults(yaml.load(readFileSync(join(root, "portals.yml"), "utf8")));
    const file = writeJobPortals(root, { id: randomUUID(), engine: "full", filters: { positive: [] } });
    const overlay = yaml.load(readFileSync(file, "utf8"));
    rmSync(file, { force: true });
    const shown = emptyListDefaults({ positive: [], negative: [] }, defaults, "full").find((row) => row.field === "negative");
    assert.deepEqual(overlay.title_filter_full.negative, []);
    assert.equal(shown, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writeJobPortals() reads the CAREER_OPS_PORTALS override like the filters route", () => {
  const root = mkdtempSync(join(tmpdir(), "portals-filter-override-"));
  const previous = process.env.CAREER_OPS_PORTALS;
  try {
    const override = join(root, "override.yml");
    writeFileSync(join(root, "portals.yml"), yaml.dump({ title_filter: { positive: ["RootRole"], negative: [] } }));
    writeFileSync(override, yaml.dump({ title_filter: { positive: ["OverrideRole"], negative: [] } }));
    process.env.CAREER_OPS_PORTALS = override;
    const file = writeJobPortals(root, { id: randomUUID(), engine: "full", filters: { positive: [] } });
    const overlay = yaml.load(readFileSync(file, "utf8"));
    rmSync(file, { force: true });
    assert.deepEqual(overlay.title_filter.positive, ["OverrideRole"]);
  } finally {
    if (previous === undefined) delete process.env.CAREER_OPS_PORTALS;
    else process.env.CAREER_OPS_PORTALS = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test("the values shown match the lists writeJobPortals() falls back to", () => {
  const root = mkdtempSync(join(tmpdir(), "portals-filter-defaults-"));
  try {
    writeFileSync(join(root, "portals.yml"), yaml.dump({
      title_filter: { positive: ["Engineer"], negative: ["Intern"] },
      title_filter_full: { negative: ["Contractor"] },
      location_filter: { allow: ["Remote"], block: ["India"], block_hard: ["USA"], always_allow: ["Berlin"] },
    }));
    const defaults = portalsFilterDefaults(yaml.load(readFileSync(join(root, "portals.yml"), "utf8")));
    for (const engine of ["full", "portals"]) {
      const file = writeJobPortals(root, { id: randomUUID(), engine, filters: { positive: [] } });
      const overlay = yaml.load(readFileSync(file, "utf8"));
      rmSync(file, { force: true });
      const rows = Object.fromEntries(emptyListDefaults({ positive: [] }, defaults, engine).map((row) => [row.field, row.values]));
      assert.deepEqual(overlay.title_filter.positive, rows.positive, `${engine}: positive`);
      const negative = engine === "full" ? overlay.title_filter_full.negative : overlay.title_filter.negative;
      assert.deepEqual(negative, rows.negative, `${engine}: negative`);
      assert.deepEqual(overlay.location_filter.allow, rows.allow, `${engine}: allow`);
      assert.deepEqual(overlay.location_filter.block, rows.block, `${engine}: block`);
      assert.deepEqual(overlay.location_filter.block_hard, rows.blockHard, `${engine}: block_hard`);
      assert.deepEqual(overlay.location_filter.always_allow, rows.alwaysAllow, `${engine}: always_allow`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
