import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunCache, localModules, localModulesToken } from "../../src/lib/stats-cache.mjs";
import { filesToken } from "../../src/lib/stat-file-cache.mjs";

const fallback = () => "failed";

function counter(value = "ok") {
  const fn = async () => {
    fn.calls++;
    return value;
  };
  fn.calls = 0;
  return fn;
}

test("a result is reused while the token stays the same", async () => {
  const get = createRunCache({ fallback });
  const run = counter();
  assert.equal(await get(() => "a", run), "ok");
  assert.equal(await get(() => "a", run), "ok");
  assert.equal(run.calls, 1);
});

test("a new token runs again", async () => {
  const get = createRunCache({ fallback });
  const run = counter();
  await get(() => "a", run);
  await get(() => "b", run);
  assert.equal(run.calls, 2);
});

test("calls during a run share it", async () => {
  const get = createRunCache({ fallback });
  let release;
  let calls = 0;
  const run = () => {
    calls++;
    return new Promise((resolve) => (release = () => resolve("ok")));
  };
  const both = Promise.all([get(() => "a", run), get(() => "a", run)]);
  // The run starts on a later tick; wait for it before letting it finish.
  while (!release) await new Promise((r) => setImmediate(r));
  release();
  assert.deepEqual(await both, ["ok", "ok"]);
  assert.equal(calls, 1);
});

test("a result keep() rejects is not reused", async () => {
  const get = createRunCache({ keep: (v) => v === "ok", fallback });
  const run = counter("bad");
  await get(() => "a", run);
  await get(() => "a", run);
  assert.equal(run.calls, 2);
});

test("a run that throws answers the fallback and does not stay in flight", async () => {
  const get = createRunCache({ fallback });
  let calls = 0;
  const boom = () => {
    calls++;
    throw new Error("no script");
  };
  assert.equal(await get(() => "a", boom), "failed");
  assert.equal(await get(() => "a", boom), "failed");
  assert.equal(calls, 2);
});

test("a token that changes during the run keeps the result out of the cache", async () => {
  const get = createRunCache({ fallback });
  let version = "a";
  const run = counter();
  const runAndEdit = async () => {
    const value = await run();
    version = "b";
    return value;
  };
  await get(() => version, runAndEdit);
  version = "a";
  await get(() => version, runAndEdit);
  assert.equal(run.calls, 2);
});

function tree() {
  const dir = mkdtempSync(join(tmpdir(), "co-stats-graph-"));
  mkdirSync(join(dir, "lib"));
  writeFileSync(join(dir, "entry.mjs"), `import { a } from './lib/a.mjs';\nexport { b } from "./b.mjs";\nimport 'node:fs';\nimport yaml from 'yaml';\n`);
  writeFileSync(join(dir, "lib", "a.mjs"), `import '../c.mjs';\nconst d = await import('./d.mjs');\n`);
  writeFileSync(join(dir, "b.mjs"), `import { a } from './lib/a.mjs';\n`);
  writeFileSync(join(dir, "c.mjs"), "");
  writeFileSync(join(dir, "lib", "d.mjs"), "");
  return dir;
}

test("localModules follows relative imports through the graph, once each", () => {
  const dir = tree();
  try {
    const found = localModules(join(dir, "entry.mjs")).map((f) => f.slice(dir.length + 1).replaceAll("\\", "/")).sort();
    assert.deepEqual(found, ["b.mjs", "c.mjs", "entry.mjs", "lib/a.mjs", "lib/d.mjs"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("localModulesToken changes when a module deep in the graph changes", () => {
  const dir = tree();
  try {
    const entry = join(dir, "entry.mjs");
    const first = localModulesToken(entry, filesToken);
    assert.equal(localModulesToken(entry, filesToken), first);
    appendFileSync(join(dir, "lib", "d.mjs"), "export const x = 1;\n");
    assert.notEqual(localModulesToken(entry, filesToken), first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a module added to the graph is watched after the edit that imports it", () => {
  const dir = tree();
  try {
    const entry = join(dir, "entry.mjs");
    localModulesToken(entry, filesToken);
    writeFileSync(join(dir, "e.mjs"), "");
    appendFileSync(join(dir, "c.mjs"), "import './e.mjs';\n");
    const withE = localModulesToken(entry, filesToken);
    appendFileSync(join(dir, "e.mjs"), "export const y = 2;\n");
    assert.notEqual(localModulesToken(entry, filesToken), withE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
