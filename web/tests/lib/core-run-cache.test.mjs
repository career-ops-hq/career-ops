import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunCache, dataRootDeps } from "../../src/lib/core-run-cache.mjs";

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "core-run-cache-"));
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data", "applications.md"), "# Applications\n");
  return dir;
}

test("an unchanged dependency reuses the run; a changed one runs again", async (t) => {
  const dir = scratch();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = createRunCache();
  const deps = dataRootDeps(dir, {});
  let runs = 0;
  const run = async () => `out-${++runs}`;
  assert.equal(await cache.get("k", deps, run), "out-1");
  assert.equal(await cache.get("k", deps, run), "out-1");
  writeFileSync(join(dir, "data", "applications.md"), "# Applications\n| 1 | changed |\n");
  assert.equal(await cache.get("k", deps, run), "out-2");
});

test("a new file in a watched folder drops the cached run", async (t) => {
  const dir = scratch();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = createRunCache();
  let runs = 0;
  const run = async () => ++runs;
  await cache.get("k", dataRootDeps(dir, {}), run);
  mkdirSync(join(dir, "reports"));
  writeFileSync(join(dir, "reports", "001-acme.md"), "# Acme\n");
  assert.equal(await cache.get("k", dataRootDeps(dir, {}), run), 2);
});

test("the TTL and the local day bound a cached run", async () => {
  let clock = new Date(2026, 10, 30, 10, 0, 0).getTime();
  const cache = createRunCache({ ttlMs: 1000, now: () => clock });
  let runs = 0;
  const run = async () => ++runs;
  await cache.get("k", [], run);
  clock += 500;
  assert.equal(await cache.get("k", [], run), 1);
  clock += 600;
  assert.equal(await cache.get("k", [], run), 2);

  const day = createRunCache({ ttlMs: 24 * 3600_000, now: () => clock });
  clock = new Date(2026, 10, 30, 23, 59, 0).getTime();
  await day.get("k", [], run);
  clock = new Date(2026, 11, 1, 0, 1, 0).getTime();
  assert.equal(await day.get("k", [], run), 4);
});

test("a caller's own ttlMs outlives the default TTL for its key only", async () => {
  let clock = new Date(2026, 10, 30, 10, 0, 0).getTime();
  const cache = createRunCache({ ttlMs: 1000, now: () => clock });
  let runs = 0;
  const run = async () => ++runs;
  await cache.get("long", [], run, { ttlMs: 10_000 });
  await cache.get("short", [], run);
  clock += 5000;
  assert.equal(await cache.get("long", [], run, { ttlMs: 10_000 }), 1);
  assert.equal(await cache.get("short", [], run), 3);
  clock += 6000;
  assert.equal(await cache.get("long", [], run, { ttlMs: 10_000 }), 4);
});

test("concurrent calls share one run, and a rejected or refused value is not cached", async () => {
  const cache = createRunCache();
  let runs = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  const slow = async () => {
    runs++;
    await gate;
    return "ok";
  };
  const a = cache.get("k", [], slow);
  const b = cache.get("k", [], slow);
  release();
  assert.deepEqual(await Promise.all([a, b]), ["ok", "ok"]);
  assert.equal(runs, 1);

  let fails = 0;
  await assert.rejects(cache.get("f", [], async () => { fails++; throw new Error("boom"); }));
  await assert.rejects(cache.get("f", [], async () => { fails++; throw new Error("boom"); }));
  assert.equal(fails, 2);

  let empties = 0;
  const empty = async () => { empties++; return ""; };
  await cache.get("e", [], empty, { cacheIf: (v) => v !== "" });
  await cache.get("e", [], empty, { cacheIf: (v) => v !== "" });
  assert.equal(empties, 2);
});
