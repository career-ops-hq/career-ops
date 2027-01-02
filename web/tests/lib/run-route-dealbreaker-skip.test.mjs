// /api/run with a dealbreaker stop (#10740): the backend writes the same SKIP
// tracker row the headless run writes and still reports a gated stop, and an
// explicit "evaluate anyway" run carries that answer in the worker prompt.
//
// The real route handler runs with stubbed CLI lookup, worker process, JD
// prefetch and tracker scripts; no AI CLI or network is touched.
//
// Run (from web/):  node --experimental-strip-types --test tests/lib/run-route-dealbreaker-skip.test.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const WEB = fileURLToPath(new URL("../../", import.meta.url));
const CHECKOUT = path.resolve(WEB, "..");
const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "co-run-dealbreaker-")));

const savedCwd = process.cwd();
process.chdir(WEB);
const savedEnv = {};
for (const key of ["CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_PROFILE", "CAREER_OPS_TRACKER"]) {
  savedEnv[key] = process.env[key];
  delete process.env[key];
}
process.env.CAREER_OPS_ROOT = DATA;
after(() => {
  process.chdir(savedCwd);
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(DATA, { recursive: true, force: true });
});

const cliStub = `export const resolveCliOrFallback = () => ({ spec: { id: "claude", name: "Claude" }, binPath: "/fixture/never-run" });
export const cliSubstitutionNotice = () => null;
export const cliUnavailableError = () => ({ error: "Fixture CLI unavailable" });`;
const workerStub = `import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
export function spawnHeadlessCli(bin, args) {
  (globalThis.__workerPrompts ??= []).push(args.join("\\n"));
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = null;
  child.pid = 0;
  child.kill = () => true;
  setTimeout(() => {
    child.stdout.end(globalThis.__workerAnswer);
    child.stderr.end();
    setTimeout(() => child.emit("close", 0, null), 20);
  }, 5);
  return child;
}`;
const realPrefetch = new URL("../../src/lib/jd-prefetch.mjs", import.meta.url).href;
const prefetchStub = `export { isTruncatedJd } from ${JSON.stringify(realPrefetch)};
export async function prefetchJd() { return null; }`;
const childProcessStub = `export * from "node:child_process";
export function spawn(...args) { return globalThis.__routeSpawn(...args); }`;
register(`data:text/javascript,${encodeURIComponent(`
  const stubs = ${JSON.stringify({ "@/lib/clis": cliStub, "@/lib/spawn-cli.mjs": workerStub, "@/lib/jd-prefetch.mjs": prefetchStub })};
  const childProcessStub = ${JSON.stringify(childProcessStub)};
  export function resolve(specifier, context, nextResolve) {
    const asData = (src) => ({ url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true });
    if (Object.hasOwn(stubs, specifier)) return asData(stubs[specifier]);
    if (specifier === "node:child_process" && context.parentURL?.endsWith("/src/app/api/run/route.ts")) return asData(childProcessStub);
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const { EventEmitter } = await import("node:events");
const { PassThrough } = await import("node:stream");

fs.writeFileSync(path.join(DATA, "cv.md"), "# Fictional candidate\n\n" + "Built fixtures for tests. ".repeat(20));
fs.mkdirSync(path.join(DATA, "data"));
fs.mkdirSync(path.join(DATA, "batch", "tracker-additions"), { recursive: true });
fs.writeFileSync(path.join(DATA, "data", "applications.md"),
  "# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|---|---|---|---|---|---|---|---|---|\n");

const URL_ONE = "https://jobs.example.test/10740";
const stopText = `Stopped before Block A.\n\n<<evaluation-gate>>\n${JSON.stringify({
  status: "needs_confirmation", reason: "dealbreaker", message: "This breaks your rule: no fully on-site roles.",
  company: "Fabrikam", role: "Product Designer", rule: "No fully on-site roles",
  jd_line: "This role is on site five days a week.",
})}\n<</evaluation-gate>>\nVERDICT: N/A/5 — The rule is broken.`;

let launches = [];
let capturedTsv = "";
globalThis.__routeSpawn = (execPath, args, options) => {
  const script = args[0];
  launches.push({ script: path.basename(script), cwd: options?.cwd });
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => true;
  let stdout = "";
  const name = path.basename(script);
  let stdin = "";
  child.stdin.on("data", (chunk) => { stdin += chunk.toString(); });
  if (name === "reserve-report-num.mjs" && !args.includes("--release")) stdout = "007\n";
  if (name === "persist-evaluation-report.mjs") {
    child.stdin.on("end", () => {
      const payload = JSON.parse(stdin);
      const labels = ["num", "date", "company", "role", "status", "score", "pdf", "report", "notes"];
      const notes = `${payload.jdReference ? `JD: ${payload.jdReference}; ` : ""}Dealbreaker: "${payload.rule}" vs "${payload.jdLine}"`;
      const fields = [payload.num, payload.today, payload.company, payload.role, "SKIP", "N/A", "❌", "-", notes];
      if (payload.url) { labels.push("url"); fields.push(payload.url); }
      fs.writeFileSync(path.join(DATA, "batch", "tracker-additions", `${payload.num}-${payload.slug}.tsv`), `${labels.join("\t")}\n${fields.join("\t")}\n`);
    });
  }
  let exitCode = 0;
  if (name === "merge-tracker.mjs") {
    if (globalThis.__mergeExit) {
      exitCode = 1;
    } else {
      const dir = path.join(DATA, "batch", "tracker-additions");
      for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (!file.endsWith(".tsv")) continue;
        capturedTsv = fs.readFileSync(path.join(dir, file), "utf8");
        fs.rmSync(path.join(dir, file));
      }
    }
  }
  setTimeout(() => {
    child.stdout.end(stdout);
    child.stderr.end(exitCode ? "merge failed\n" : "");
    setTimeout(() => child.emit("close", exitCode, null), 5);
  }, 5);
  return child;
};

const { POST } = await import("../../src/app/api/run/route.ts");

async function run(extra = {}) {
  launches = [];
  capturedTsv = "";
  globalThis.__workerPrompts = [];
  globalThis.__workerAnswer = stopText;
  const response = await POST(new Request("http://fixture.invalid/api/run", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "evaluate", cliId: "claude", input: URL_ONE, ...extra }),
  }));
  return { status: response.status, events: (await response.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
}

test("a dealbreaker stop writes the SKIP row and still reports a gated stop", async () => {
  const { status, events } = await run();
  assert.equal(status, 200);
  const gated = events.find((e) => e.type === "gated");
  assert.equal(gated.reason, "dealbreaker");
  assert.equal(gated.trackerRow, true);
  assert.equal(events.some((e) => e.type === "done" || e.type === "error"), false, JSON.stringify(events));
  assert.deepEqual(launches, [
    { script: "reserve-report-num.mjs", cwd: DATA },
    { script: "persist-evaluation-report.mjs", cwd: DATA },
    { script: "merge-tracker.mjs", cwd: DATA },
    { script: "reserve-report-num.mjs", cwd: DATA },
  ]);
  const [labels, cells] = capturedTsv.trim().split("\n").map((line) => line.split("\t"));
  assert.deepEqual(labels, ["num", "date", "company", "role", "status", "score", "pdf", "report", "notes", "url"]);
  assert.deepEqual(cells.slice(0, 8), ["007", cells[1], "Fabrikam", "Product Designer", "SKIP", "N/A", "❌", "-"]);
  assert.equal(cells[8], 'Dealbreaker: "No fully on-site roles" vs "This role is on site five days a week."');
  assert.equal(cells[9], URL_ONE);
});

test("evaluateAnyway reaches the worker prompt only when explicitly requested", async () => {
  await run();
  assert.doesNotMatch(globalThis.__workerPrompts.at(-1), /explicitly answered this posting's dealbreaker stop/);
  await run({ evaluateAnyway: true });
  assert.match(globalThis.__workerPrompts.at(-1), /explicitly answered this posting's dealbreaker stop: evaluate it anyway/);
});

test("a non-boolean evaluateAnyway is refused before any worker starts", async () => {
  const { status } = await run({ evaluateAnyway: "yes" });
  assert.equal(status, 400);
  assert.deepEqual(launches, []);
});

test("a pending SKIP row is not reported as a tracker row", async () => {
  globalThis.__mergeExit = 1;
  try {
    const { status, events } = await run();
    assert.equal(status, 200);
    const gated = events.find((e) => e.type === "gated");
    assert.equal(gated.reason, "dealbreaker");
    assert.equal(gated.trackerRow, undefined);
    assert.ok(events.some((e) => e.type === "text" && e.text.includes("merge-tracker.mjs failed")), JSON.stringify(events));
    assert.equal(fs.readdirSync(path.join(DATA, "batch", "tracker-additions")).filter((f) => f.endsWith(".tsv")).length, 1);
  } finally {
    globalThis.__mergeExit = 0;
    for (const file of fs.readdirSync(path.join(DATA, "batch", "tracker-additions"))) {
      if (file.endsWith(".tsv")) fs.rmSync(path.join(DATA, "batch", "tracker-additions", file));
    }
  }
});
