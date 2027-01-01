import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { isSafeScheduledId } from "../../src/lib/scheduled-jobs-store.mjs";
import { stderrCause } from "../../src/lib/scheduled-scan-error.mjs";
import { MAX_ATTEMPTS, scanTimeoutMs } from "../../src/lib/scheduled-scan-timeout.mjs";
import { portalsChildEnv } from "../../src/lib/portals-config.mjs";

const ID = "11111111-1111-4111-8111-111111111111";
const CWD = path.join(path.parse(process.cwd()).root, "synthetic", "web");
const RUN_SOURCE = readFileSync(new URL("../../src/app/api/scheduled-jobs/[id]/run/route.ts", import.meta.url), "utf8");
const SCHEDULER_SOURCE = readFileSync(new URL("../../src/app/api/scheduler/route.ts", import.meta.url), "utf8");

const routeCode = (source) => stripTypeScriptTypes(source).replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "");

function runHarness(env) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  const launches = [];
  const stubs = {
    spawn: (...args) => { launches.push(args); return child; },
    fs: { existsSync: () => true },
    path,
    NextResponse: Response,
    getScheduledJob: () => ({ id: ID, status: "active" }),
    isSafeScheduledId,
    stderrCause,
    MAX_ATTEMPTS,
    scanTimeoutMs,
    resolveCodeRoot: () => "/synthetic",
    portalsChildEnv,
    process: { env, execPath: "node", cwd: () => CWD },
    setTimeout: () => ({ cleared: false }),
    clearTimeout: () => {},
  };
  const POST = new Function(...Object.keys(stubs), `${routeCode(RUN_SOURCE)}\nreturn POST;`)(...Object.values(stubs));
  return {
    child,
    launch: () => launches[0],
    async start() {
      const response = POST(new Request("http://localhost/api/scheduled-jobs/run", { method: "POST" }), { params: Promise.resolve({ id: ID }) });
      await Promise.resolve();
      return { response };
    },
  };
}

function schedulerHarness(env) {
  const child = new EventEmitter();
  child.unref = () => {};
  const launches = [];
  const stubs = {
    spawn: (...args) => { launches.push(args); return child; },
    fs: { existsSync: () => true },
    path,
    NextResponse: Response,
    resolveCodeRoot: () => "/synthetic",
    schedulerStatus: async () => ({}),
    portalsChildEnv,
    process: { env, execPath: "node", cwd: () => CWD },
  };
  const POST = new Function(...Object.keys(stubs), `${routeCode(SCHEDULER_SOURCE)}\nreturn POST;`)(...Object.values(stubs));
  return {
    child,
    launch: () => launches[0],
    async start() {
      const response = POST();
      await Promise.resolve();
      child.emit("spawn");
      return { response };
    },
  };
}

const CASES = [
  ["relative", "../portals.yml", path.resolve(CWD, "../portals.yml")],
  ["absolute", path.join(CWD, "config", "custom-portals.yml"), path.join(CWD, "config", "custom-portals.yml")],
];

for (const [label, override, expected] of CASES) {
  test(`Run now passes the ${label} CAREER_OPS_PORTALS override absolute to the runner`, async () => {
    const harness = runHarness({ CAREER_OPS_PORTALS: override });
    const { response } = await harness.start();
    assert.equal(harness.launch()[2].env.CAREER_OPS_PORTALS, expected);
    harness.child.stdout.emit("data", Buffer.from(JSON.stringify({ status: "success", state: "success", rolesFound: 0 })));
    harness.child.emit("close", 0);
    assert.equal((await response).status, 200);
  });

  test(`scheduler passes the ${label} CAREER_OPS_PORTALS override absolute to the runner`, async () => {
    const harness = schedulerHarness({ CAREER_OPS_PORTALS: override });
    const { response } = await harness.start();
    assert.equal(harness.launch()[2].env.CAREER_OPS_PORTALS, expected);
    assert.equal((await response).status, 202);
  });
}
