import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { MAX_ATTEMPTS, scanTimeoutMs } from "../../src/lib/scheduled-scan-timeout.mjs";
import { isSafeScheduledId } from "../../src/lib/scheduled-jobs-store.mjs";
import { stderrCause } from "../../src/lib/scheduled-scan-error.mjs";

const ID = "11111111-1111-4111-8111-111111111111";
const routeSource = readFileSync(new URL("../../src/app/api/scheduled-jobs/[id]/run/route.ts", import.meta.url), "utf8");
const cardSource = readFileSync(new URL("../../src/components/scheduled-scans/job-card.tsx", import.meta.url), "utf8");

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
    resolveCodeRoot: () => "/synthetic",
    MAX_ATTEMPTS,
    scanTimeoutMs,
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

async function runCard(body, status = 200) {
  const source = /const handleRunNow = (async \(\) => \{[\s\S]*?\n  \});/.exec(cardSource)?.[1];
  assert.ok(source, "handleRunNow changed shape; update the harness");
  const seen = { running: [], message: null, refreshed: 0 };
  const stubs = {
    job: { id: ID },
    fetch: async () => Response.json(body, { status }),
    setRunning: (value) => seen.running.push(value),
    setRunMessage: (value) => { seen.message = value; },
    onRunFinished: () => { seen.refreshed += 1; },
  };
  const code = stripTypeScriptTypes(`const run = ${source};`);
  await new Function(...Object.keys(stubs), `${code}\nreturn run;`)(...Object.values(stubs))();
  return seen;
}

for (const [label, summary, success, message] of [
  ["completed", { status: "success", state: "success", rolesFound: 2 }, true, " Completed! Found 2 matching roles."],
  ["resumable", { status: "stopped", state: "failed", resumable: true, rolesFound: 2, message: "Sweep stopped before it finished. Saved 2 matching roles. The next run continues this sweep." }, false, "Sweep stopped before it finished. Saved 2 matching roles. The next run continues this sweep."],
]) {
  test(`Run now preserves the ${label} result through route and card`, async () => {
    const harness = routeHarness();
    const { response } = await harness.start();
    harness.child.stdout.emit("data", Buffer.from(JSON.stringify(summary)));
    harness.child.emit("close", 0);
    const res = await response;
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { success, rolesFound: 2, summary });
    assert.deepEqual(await runCard(body), { running: [true, false], message, refreshed: 1 });
    assert.ok(harness.timers.every((timer) => timer.cleared));
    assert.deepEqual(harness.kills, []);
  });
}

test("the card gives a resumable fallback instead of claiming completion", async () => {
  const seen = await runCard({ success: false, summary: { status: "stopped", resumable: true } });
  assert.equal(seen.message, "Scan incomplete. The next run continues this sweep.");
  assert.equal(seen.refreshed, 1);
});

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

test("a failed child remains an error rather than a stopped or completed run", async () => {
  const harness = routeHarness();
  const { response } = await harness.start();
  harness.child.stderr.emit("data", Buffer.from("Synthetic scanner failure\n"));
  harness.child.emit("close", 1);
  const res = await response;
  assert.equal(res.status, 500);
  assert.deepEqual(await runCard(await res.json(), res.status), {
    running: [true, false], message: " Error: Synthetic scanner failure", refreshed: 0,
  });
});
