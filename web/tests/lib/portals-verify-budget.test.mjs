// The portal health check's child timeout scales with portals.yml (#8631).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERIFY_CAP_MS,
  VERIFY_FLOOR_MS,
  VERIFY_PER_ENTRY_MS,
  countVerifiableEntries,
  verifyTimeoutMs,
} from "../../src/lib/portals-verify-budget.mjs";

test("a small portals.yml keeps the old 110 s floor", () => {
  assert.equal(verifyTimeoutMs(0), VERIFY_FLOOR_MS);
  assert.equal(verifyTimeoutMs(50), VERIFY_FLOOR_MS);
  assert.equal(VERIFY_FLOOR_MS, 110_000);
});

test("a large portals.yml gets a per-entry budget", () => {
  // 2,734 entries took 2 min 18 s from the CLI; the old limit was 110 s
  assert.equal(verifyTimeoutMs(2734), 2734 * VERIFY_PER_ENTRY_MS);
  assert.ok(verifyTimeoutMs(2734) > 138_000 * 3);
});

test("the budget is capped below the route's maxDuration", () => {
  assert.equal(verifyTimeoutMs(1_000_000), VERIFY_CAP_MS);
  assert.ok(VERIFY_CAP_MS < 1200 * 1000);
});

test("nonsense counts fall back to the floor", () => {
  for (const n of [NaN, -5, Infinity * -1]) assert.equal(verifyTimeoutMs(n), VERIFY_FLOOR_MS);
});

test("countVerifiableEntries counts enabled tracked_companies and job_boards only", () => {
  const dir = mkdtempSync(join(tmpdir(), "co-verify-budget-"));
  try {
    const file = join(dir, "portals.yml");
    writeFileSync(
      file,
      [
        "tracked_companies:",
        "  - name: A",
        "  - name: B",
        "    enabled: false",
        "  - name: C",
        "    enabled: true",
        "job_boards:",
        "  - name: Board",
        "search_queries:",
        "  - name: Q",
        "",
      ].join("\n"),
    );
    assert.equal(countVerifiableEntries(file), 3);

    writeFileSync(file, "tracked_companies: [\n");
    assert.equal(countVerifiableEntries(file), 0, "invalid YAML");
    assert.equal(countVerifiableEntries(join(dir, "missing.yml")), 0, "missing file");
    writeFileSync(file, "just a string\n");
    assert.equal(countVerifiableEntries(file), 0, "not a mapping");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("countVerifiableEntries counts exactly the rows verify-portals.mjs produces", async () => {
  // The budget is only right if both sides apply the same filter. Compare
  // against the core itself, so a change to either filter shows up here.
  // Name-only entries with no providers loaded never touch the network.
  const { verifyPortalsFile } = await import("../../../verify-portals.mjs");
  const noNetwork = async () => {
    throw new Error("unexpected fetch");
  };
  const dir = mkdtempSync(join(tmpdir(), "co-verify-parity-"));
  try {
    const file = join(dir, "portals.yml");
    const cases = {
      "both lists, disabled entries":
        "tracked_companies:\n  - name: A\n  - name: B\n    enabled: false\n  - name: C\n    enabled: true\njob_boards:\n  - name: D\n  - name: E\n    enabled: false\n",
      "non-object entries":
        "tracked_companies:\n  - plain string\n  - null\n  - 42\n  - [nested]\n  - name: A\njob_boards:\n  - true\n  - name: B\n",
      "a non-boolean enabled is still enabled": "tracked_companies:\n  - name: A\n    enabled: 'false'\n  - name: B\n    enabled: 0\n",
      "lists that are not arrays": "tracked_companies:\n  name: A\njob_boards: oops\n",
      "empty lists": "tracked_companies: []\njob_boards:\n",
    };
    for (const [label, body] of Object.entries(cases)) {
      writeFileSync(file, body);
      const { results } = await verifyPortalsFile(file, { fetchJson: noNetwork });
      assert.equal(countVerifiableEntries(file), results.length, label);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
