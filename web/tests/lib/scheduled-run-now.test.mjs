import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { isSafeScheduledId } from "../../src/lib/scheduled-jobs-store.mjs";
import { stderrCause } from "../../src/lib/scheduled-scan-error.mjs";
import { scheduledRunFeedback } from "../../src/lib/scheduled-run-feedback.mjs";
import { MAX_ATTEMPTS, scanTimeoutMs } from "../../src/lib/scheduled-scan-timeout.mjs";
import { runNowPlan, STEP_TIMEOUT_MS } from "../../src/lib/scheduled-pipeline.mjs";

const ID = "11111111-1111-4111-8111-111111111111";
const routeSource = readFileSync(new URL("../../src/app/api/scheduled-jobs/[id]/run/route.ts", import.meta.url), "utf8");

// Execute the route itself with synthetic children and a clock that never waits.
function routeHarness(job = {}, env = {}, overrides = {}) {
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
    MAX_ATTEMPTS,
    scanTimeoutMs,
    resolveCodeRoot: () => "/synthetic",
    careerOpsRoot: () => "/synthetic",
    runNowPlan: () => ({ timeoutMs: 1_000, runnerArgs: ["--steps", ""] }),
    process: { env, execPath: "node", cwd: () => "/synthetic" },
    setTimeout: (callback, delay) => {
      const timer = { callback, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => { timer.cleared = true; },
    ...overrides,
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

test("Run now fixes the scan limit and budgets every attempt plus the follow-up steps", async () => {
  const job = { engine: "portals", scanTimeoutMinutes: 40, pipeline: { detectReposts: true } };
  const harness = routeHarness(job, {}, { runNowPlan: (...args) => runNowPlan(...args, {}) });
  const { response } = await harness.start();
  assert.equal(harness.timers[0].delay, (40 * MAX_ATTEMPTS + 1) * 60_000 + STEP_TIMEOUT_MS);
  assert.deepEqual(harness.launches[0][1].slice(1), ["--job", ID, "--scan-timeout-minutes", "40", "--steps", "reposts"]);
  harness.child.stdout.emit("data", Buffer.from(JSON.stringify({ status: "success" })));
  harness.child.emit("close", 0);
  assert.equal((await response).status, 200);
});

for (const [label, summary, success, message] of [
  ["completed", { status: "success", state: "success", rolesFound: 2 }, true, " Completed! Found 2 matching roles."],
  ["resumable", { status: "stopped", state: "failed", resumable: true, rolesFound: 2, message: "Sweep stopped before it finished. Saved 2 matching roles. The next run continues this sweep." }, false, "Sweep stopped before it finished. Saved 2 matching roles. The next run continues this sweep."],
]) {
  test(`Run now preserves the ${label} result through route and feedback`, async () => {
    const harness = routeHarness();
    const { response } = await harness.start();
    harness.child.stdout.emit("data", Buffer.from(JSON.stringify(summary)));
    harness.child.emit("close", 0);
    const res = await response;
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { success, rolesFound: 2, summary });
    assert.equal(scheduledRunFeedback(body), message);
    assert.ok(harness.timers.every((timer) => timer.cleared));
    assert.deepEqual(harness.kills, []);
  });
}

test("feedback gives stopped fallbacks instead of claiming completion", () => {
  assert.equal(scheduledRunFeedback({ summary: { status: "stopped", resumable: true } }),
    "Scan incomplete. The next run continues this sweep.");
  assert.equal(scheduledRunFeedback({ summary: { status: "stopped", resumable: false } }),
    "Scan stopped before it finished.");
  assert.equal(scheduledRunFeedback({}), " Completed! Found 0 matching roles.");
});

test("a failed child remains an error rather than a stopped or completed run", async () => {
  const harness = routeHarness();
  const { response } = await harness.start();
  harness.child.stderr.emit("data", Buffer.from("Synthetic scanner failure\n"));
  harness.child.emit("close", 1);
  const res = await response;
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error, "Synthetic scanner failure");
});
