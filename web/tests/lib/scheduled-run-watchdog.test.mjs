import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { MAX_ATTEMPTS, scanTimeoutMs } from "../../src/lib/scheduled-scan-timeout.mjs";
import { isSafeScheduledId } from "../../src/lib/scheduled-jobs-store.mjs";
import { stderrCause } from "../../src/lib/scheduled-scan-error.mjs";
import { runNowTimeoutMs } from "../../src/lib/scheduled-pipeline.mjs";

const ID = "11111111-1111-4111-8111-111111111111";
const routeSource = readFileSync(new URL("../../src/app/api/scheduled-jobs/[id]/run/route.ts", import.meta.url), "utf8");

// Execute the route itself with synthetic children and a clock that never waits.
function routeHarness(job = {}, env = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const kills = [];
  child.kill = (signal) => kills.push(signal);
  const timers = [];
  const launches = [];
  const stubs = {
    spawn: (...args) => { launches.push(args); return child; },
    fs: { existsSync: () => true },
    path,
    NextResponse: Response,
    getScheduledJob: () => ({ id: ID, status: "active", ...job }),
    isSafeScheduledId,
    stderrCause,
    resolveCodeRoot: () => "/synthetic",
    careerOpsRoot: () => "/synthetic",
    // No step list here: these assertions are about the scan limit.
    runNowPlan: (scanBudgetMs, saved, codeRoot, root) => ({ timeoutMs: runNowTimeoutMs(scanBudgetMs, saved, codeRoot, root, env), runnerArgs: [] }),
    MAX_ATTEMPTS,
    scanTimeoutMs,
    process: { env, platform: "linux", kill: (pid, signal) => kills.push([pid, signal]), execPath: "node", cwd: () => "/synthetic" },
    setTimeout: (callback, delay) => {
      const timer = { callback, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => { timer.cleared = true; },
  };
  const code = stripTypeScriptTypes(routeSource).replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "");
  const POST = new Function(...Object.keys(stubs), `${code}\nreturn POST;`)(...Object.values(stubs));
  return {
    child, timers, kills, launches,
    start: async () => {
      const response = POST(new Request("http://localhost/api/scheduled-jobs/run", { method: "POST" }), { params: Promise.resolve({ id: ID }) });
      await Promise.resolve();
      return { response };
    },
  };
}

for (const [label, job, env, minutes] of [
  ["default", {}, {}, 25],
  ["job", { scanTimeoutMinutes: 120 }, {}, 120],
  ["environment", {}, { CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES: "120" }, 120],
  ["job precedence", { scanTimeoutMinutes: 120 }, { CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES: "90" }, 120],
]) {
  test(`manual watchdog allows all attempts at the ${label} budget`, async () => {
    const harness = routeHarness(job, env);
    const { response } = await harness.start();
    assert.equal(harness.timers[0].delay, minutes * 60_000 * MAX_ATTEMPTS + 60_000);
    assert.deepEqual(harness.launches[0][1].slice(1), ["--job", ID, "--scan-timeout-minutes", String(minutes)]);
    assert.deepEqual(harness.kills, []);
    harness.timers[0].callback();
    assert.deepEqual(harness.kills, ["SIGTERM"]);
    assert.equal(harness.timers[1].delay, 5_000);
    harness.timers[1].callback();
    assert.deepEqual(harness.kills, ["SIGTERM", "SIGKILL"]);
    harness.child.emit("close", null);
    const res = await response;
    assert.equal(res.status, 504);
    assert.deepEqual(await res.json(), { error: "Scheduled scan timed out." });
    assert.ok(harness.timers.every((timer) => timer.cleared));
  });
}


test("answers 504 after the limit even when a step keeps stderr open", async () => {
  const h = routeHarness();
  const { response } = await h.start();
  // "close" never fires. Each timer may start the next one.
  for (let i = 0; i < h.timers.length; i += 1) h.timers[i].callback();
  const pending = new Promise((resolve) => setTimeout(resolve, 200, "pending"));
  assert.equal(await Promise.race([response.then((r) => r.status), pending]), 504);
});

test("Run now sends the budgeted pipeline and signals the whole POSIX group", async () => {
  const pipeline = { archivePostings: true };
  const h = routeHarness({ pipeline });
  h.child.pid = 1234;
  const { response } = await h.start();
  const opts = h.launches[0][2];
  assert.equal(opts.env.CAREER_OPS_MANUAL_PIPELINE, JSON.stringify(pipeline));
  assert.equal(opts.detached, true);
  h.timers[0].callback();
  h.child.emit("exit", null);
  h.timers[1].callback();
  assert.deepEqual(h.kills, [[-1234, "SIGTERM"], [-1234, "SIGKILL"]]);
  h.child.emit("close", null);
  assert.equal((await response).status, 504);
});

test("a runner that exits before timeout does not wait on inherited stderr", async () => {
  const h = routeHarness();
  const { response } = await h.start();
  h.child.stderr.emit("data", Buffer.from("Scheduled pipeline changed. Try running it again."));
  h.child.emit("exit", 1);
  assert.ok(h.timers[0].cleared);
  assert.equal(h.timers[1].delay, 1_000);
  h.timers[1].callback();
  assert.equal((await response).status, 409);
  assert.deepEqual(h.kills, []);
});
