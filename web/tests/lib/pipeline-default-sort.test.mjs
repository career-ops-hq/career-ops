import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSort, isReposted } from "../../src/lib/pipeline-sort.mjs";
import { sortRows } from "../../src/lib/core/pipeline-sort.mjs";

const KEYS = ["tracker", "company", "score", "date", "posted", "reposted"];
const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "components", "pipeline-view.tsx"), "utf8");

test("no sort param defaults to score, best fit first", () => {
  assert.deepEqual(resolveSort(null, null, KEYS), { key: "score", dir: -1 });
  assert.deepEqual(resolveSort(undefined, "", KEYS), { key: "score", dir: -1 });
});

test("an explicit sort param wins over the default", () => {
  assert.deepEqual(resolveSort("score", null, KEYS), { key: "score", dir: -1 });
  assert.deepEqual(resolveSort("company", "1", KEYS), { key: "company", dir: 1 });
});

test("an unknown sort param falls back to score, not the default", () => {
  assert.deepEqual(resolveSort("", null, KEYS), { key: "score", dir: -1 });
  assert.deepEqual(resolveSort("bogus", null, KEYS), { key: "score", dir: -1 });
});

test("a saved view applies its own sort through the URL, so it wins over the default", () => {
  assert.deepEqual(resolveSort("score", "-1", KEYS), { key: "score", dir: -1 });
});

test("posted desc, chosen explicitly, puts undated rows last", () => {
  const rows = [
    { n: "1", role: "none" },
    { n: "2", role: "old", postedAt: "2026-01-01" },
    { n: "3", role: "new", postedAt: "2026-11-01" },
  ];
  const { key, dir } = resolveSort("posted", null, KEYS);
  assert.deepEqual(sortRows(rows, { key, dir }, () => NaN).map((r) => r.role), ["new", "old", "none"]);
});

test("a row reposted after its first posted date is reposted", () => {
  assert.equal(isReposted({ postedAt: "2026-01-01", repostedAt: "2026-03-01" }), true);
  assert.equal(isReposted({ postedAt: "2026-03-01", repostedAt: "2026-03-01" }), false);
  assert.equal(isReposted({ postedAt: "2026-01-01" }), false);
  assert.equal(isReposted({}), false);
});

test("the Pipeline row renders a Reposted badge from isReposted", () => {
  assert.match(source, /isReposted\(r\)[\s\S]{0,200}Reposted/);
});
