// /api/stats runs stats.mjs, which reads the whole scan history. The route
// keeps an answer until one of the files stats.mjs reads changes, so these
// tests count how often the stand-in script runs.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const codeRoot = mkdtempSync(join(tmpdir(), "co-stats-cache-code-"));
const dataRoot = mkdtempSync(join(tmpdir(), "co-stats-cache-data-"));
const runsFile = join(codeRoot, "runs.txt");
const ENV_KEYS = ["CAREER_OPS_CODE_ROOT", "CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_TRACKER", "CAREER_OPS_PROFILE"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

before(() => {
  process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = "";
  process.env.CAREER_OPS_PROFILE = "";
  mkdirSync(join(dataRoot, "data"));
  writeFileSync(join(dataRoot, "data", "applications.md"), "# Applications\n");
  writeFileSync(join(dataRoot, "data", "scan-history.tsv"), "https://jobs.example.com/a\n");
  writeFileSync(runsFile, "");
  mkdirSync(join(codeRoot, "lib"));
  writeFileSync(join(codeRoot, "lib", "helper.mjs"), "export const v = 1;\n");
  standIn(true);
});

after(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(codeRoot, { recursive: true, force: true });
  rmSync(dataRoot, { recursive: true, force: true });
});

/** A stats.mjs that records each run, then answers or fails. */
function standIn(ok) {
  writeFileSync(
    join(codeRoot, "stats.mjs"),
    `import { appendFileSync } from "node:fs";\n` +
      `import "./lib/helper.mjs";\n` +
      `appendFileSync(${JSON.stringify(runsFile)}, "run\\n");\n` +
      (ok ? `console.log(JSON.stringify({ ok: true }));\n` : `process.exit(1);\n`),
  );
}

const runs = () => readFileSync(runsFile, "utf8").split("\n").filter(Boolean).length;
const { GET } = await import("@/app/api/stats/route.ts");
const get = async () => (await GET()).json();

test("a second request with no file changed reuses the first answer", async () => {
  // Start from a changed file, so an answer kept by another test is not reused.
  appendFileSync(join(dataRoot, "data", "scan-history.tsv"), "https://jobs.example.com/fresh\n");
  const before = runs();
  assert.deepEqual(await get(), { available: true, stats: { ok: true } });
  assert.deepEqual(await get(), { available: true, stats: { ok: true } });
  assert.equal(runs() - before, 1);
});

test("an edited scan history or tracker runs the script again", async () => {
  await get();
  const before = runs();
  appendFileSync(join(dataRoot, "data", "scan-history.tsv"), "https://jobs.example.com/b\n");
  await get();
  appendFileSync(join(dataRoot, "data", "applications.md"), "| 1 | x |\n");
  await get();
  assert.equal(runs() - before, 2);
});

test("an edited module that stats.mjs imports runs the script again", async () => {
  await get();
  const before = runs();
  appendFileSync(join(codeRoot, "lib", "helper.mjs"), "export const w = 2;\n");
  await get();
  assert.equal(runs() - before, 1);
});

test("an edited shipped file that those modules read runs the script again", async () => {
  mkdirSync(join(codeRoot, "templates"));
  for (const file of [join(codeRoot, "templates", "states.yml"), join(codeRoot, "tracker-aliases.json")]) {
    writeFileSync(file, "{}\n");
    await get();
    const before = runs();
    appendFileSync(file, "\n");
    await get();
    assert.equal(runs() - before, 1, file);
  }
});

test("a file that appears later runs the script again", async () => {
  await get();
  const before = runs();
  writeFileSync(join(dataRoot, "data", "follow-ups.md"), "# Follow-ups\n");
  await get();
  assert.equal(runs() - before, 1);
});

test("requests that arrive together share one run", async () => {
  appendFileSync(join(dataRoot, "data", "scan-history.tsv"), "https://jobs.example.com/c\n");
  const before = runs();
  const bodies = await Promise.all([get(), get(), get()]);
  assert.equal(runs() - before, 1);
  for (const body of bodies) assert.equal(body.available, true);
});

test("a failed run is not kept", async () => {
  standIn(false);
  const before = runs();
  assert.deepEqual(await get(), { available: false, stats: null });
  assert.deepEqual(await get(), { available: false, stats: null });
  assert.equal(runs() - before, 2);
  standIn(true);
  assert.equal((await get()).available, true);
});
