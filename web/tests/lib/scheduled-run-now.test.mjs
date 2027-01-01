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
import { portalsChildEnv } from "../../src/lib/portals-config.mjs";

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
  const stubs = {
    spawn: () => child,
    fs: { existsSync: () => true },
    path,
    NextResponse: Response,
    getScheduledJob: () => ({ id: ID, status: "active", ...job }),
    isSafeScheduledId,
    stderrCause,
    MAX_ATTEMPTS,
    scanTimeoutMs,
    resolveCodeRoot: () => "/synthetic",
    portalsChildEnv,
    process: { env, execPath: "node", cwd: () => "/synthetic" },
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
    child, timers, kills,
    start: async () => {
      const response = POST(new Request("http://localhost/api/scheduled-jobs/run", { method: "POST" }), { params: Promise.resolve({ id: ID }) });
      await Promise.resolve();
      return { response };
    },
  };
}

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
