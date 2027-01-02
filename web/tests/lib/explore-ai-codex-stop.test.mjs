// Stopping an AI search with Codex waits for what the CLI started.
//
// The CLI on PATH can be a launcher that dies from the stop at once, while the
// process it started is still winding down in the same process group and writes
// the answer last. The route reads that answer, and removes the temporary
// workspace, on the child's "close". So the stop has to go through the
// launcher's own kill (spawn-cli.mjs): that is how it knows not to close the
// output of a run that was stopped.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const posixOnly = process.platform === "win32" ? "needs a shebang script and process groups" : false;

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "co-codex-stop-")));
const bin = path.join(dir, "codex");
const started = path.join(dir, "started");
const ended = path.join(dir, "ended");
// The worker takes 2 s to stop, longer than the launcher waits after an exit it
// takes for a voluntary one, and less than the 5 s before the SIGKILL.
const worker = `
const fs = require("node:fs");
process.on("SIGTERM", () => setTimeout(() => {
  fs.writeFileSync(process.env.FIXTURE_ENDED, fs.existsSync(process.env.FIXTURE_RESULT) ? "workspace kept" : "workspace gone");
  try { fs.writeFileSync(process.env.FIXTURE_RESULT, "Late answer"); } catch {}
  process.exit(0);
}, 2000));
fs.writeFileSync(process.env.FIXTURE_RESULT, "");
fs.writeFileSync(process.env.FIXTURE_STARTED, process.cwd());
setTimeout(() => process.exit(), 15000);`;
fs.writeFileSync(bin, `#!${process.execPath}
const args = process.argv.slice(2);
const result = args[args.indexOf("--output-last-message") + 1];
require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(worker)}], {
  stdio: "inherit",
  env: { ...process.env, FIXTURE_RESULT: result, FIXTURE_STARTED: ${JSON.stringify(started)}, FIXTURE_ENDED: ${JSON.stringify(ended)} },
});
`);
fs.chmodSync(bin, 0o755);

const cliStub = `export const resolveCliOrFallback = () => ({ spec: { id: "codex", name: "Codex", args: (p) => ["exec", p] }, binPath: ${JSON.stringify(bin)}, substitutedFrom: null });
export const cliSubstitutionNotice = () => null;
export const cliUnavailableError = () => ({ error: "Fixture CLI unavailable" });`;
// The stand-in has no --help for the probe of Codex's flags to read.
const probe = new URL("../../src/lib/cli-fencing-probe.mjs", import.meta.url).href;
const probeStub = `export * from ${JSON.stringify(probe)};
export const codexFencingSupported = async () => true;`;
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    const stubs = ${JSON.stringify({ "@/lib/clis": cliStub, "@/lib/cli-fencing-probe.mjs": probeStub })};
    if (Object.hasOwn(stubs, specifier)) return { url: "data:text/javascript," + encodeURIComponent(stubs[specifier]), shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST } = await import("../../src/app/api/explore/ai/route.ts");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 500; i++) {
    if (check()) return;
    await sleep(20);
  }
  assert.fail(`timed out waiting for ${what}`);
}

// Not just present: a new file is empty for a moment.
const written = (file) => fs.existsSync(file) && fs.statSync(file).size > 0;

/** Start a search and return its response and a function that runs out its time limit. */
async function startSearch(t) {
  const root = fs.mkdtempSync(path.join(dir, "root-"));
  fs.mkdirSync(path.join(root, "modes"));
  fs.writeFileSync(path.join(root, "modes", "_profile.md"), "# Profile\nTarget: platform roles in fictional cities.\n");
  const saved = Object.fromEntries(["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_PROFILE", "CAREER_OPS_DATA_DIR"].map((key) => [key, process.env[key]]));
  for (const key of Object.keys(saved)) delete process.env[key];
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  fs.rmSync(started, { force: true });
  fs.rmSync(ended, { force: true });
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  // The search has eight minutes. Keep that timer's callback instead of waiting.
  let timeUp;
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    if (ms === 480_000) timeUp = fn;
    return realSetTimeout(fn, ms, ...args);
  });
  const response = await POST(new Request("http://fixture.invalid/api/explore/ai", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "platform roles", cliId: "codex" }),
  }));
  assert.equal(response.status, 200);
  await until(() => written(started), "the worker to start");
  return { response, workspace: fs.readFileSync(started, "utf8"), timeUp: () => timeUp() };
}

test("a Codex search that runs out of time still shows the answer its worker writes last", { timeout: 20_000, skip: posixOnly }, async (t) => {
  const { response, workspace, timeUp } = await startSearch(t);
  timeUp();
  const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events.filter((event) => event.type === "text").map((event) => event.text).join(""), "Late answer");
  // The answer is kept, and the search is not passed off as one that finished.
  assert.deepEqual(events.at(-1), { type: "complete", text: "[Codex: search incomplete — timed out after 8 minutes]", failed: true });
  assert.equal(fs.readFileSync(ended, "utf8"), "workspace kept");
  assert.equal(fs.existsSync(workspace), false, "the workspace is removed once the worker is gone");
});

test("canceling a Codex search keeps its workspace until the worker is gone", { timeout: 20_000, skip: posixOnly }, async (t) => {
  const { response, workspace } = await startSearch(t);
  await response.body.cancel();
  await until(() => written(ended), "the worker to end");
  assert.equal(fs.readFileSync(ended, "utf8"), "workspace kept");
  await until(() => !fs.existsSync(workspace), "the workspace to be removed");
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
