// Opening an application form closes the forms nobody is coming back to. It counted 15
// minutes from when a form was opened, whatever had happened to it since, so a form in a
// second browser tab closed the window the user was still checking in the first.
//
// The windows and the clock are stand-ins. No browser starts and nothing is sent.
//
// Run from web/: node --experimental-strip-types --test tests/lib/apply-window-stays-open.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import "../helpers/web-ts-alias-loader.mjs";

const root = mkdtempSync(join(tmpdir(), "apply-window-"));
process.env.CAREER_OPS_ROOT = root;
delete process.env.CAREER_OPS_PROFILE;

const { setHostResolver } = await import("../../../liveness-browser.mjs");
const { openSession, handoffSession } = await import("../../src/lib/apply/session.ts");
const routes = {};
for (const name of ["prefill", "fill", "drive"]) routes[name] = (await import(`../../src/app/api/apply/${name}/route.ts`)).POST;

const MINUTE = 60_000;
const now = Date.now;
const FORM = {
  title: "Fictional role",
  fields: [{ id: "f0", label: "Email", type: "email", required: true }],
  questions: [{ type: "email", label: "Email" }],
};

/** A browser window that shows FORM and only knows whether it is open. */
function standInWindow() {
  const nothing = { count: async () => 0, first: () => nothing };
  const page = {
    url: () => "https://jobs.example.test/form",
    evaluate: async (read) => (String(read).includes("questions") ? FORM : null),
    goto: async () => ({ status: () => 200, headers: () => ({}) }),
    waitForSelector: async () => null,
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    screenshot: async () => Buffer.from(""),
    title: async () => FORM.title,
    locator: () => nothing,
    bringToFront: async () => {},
    frames: () => [page],
    mainFrame: () => page,
    context: () => context,
    on() {},
    off() {},
  };
  const context = {
    open: true,
    pages: () => (context.open ? [page] : []),
    newPage: async () => page,
    close: async () => { context.open = false; },
    newCDPSession: async () => { throw new Error("stand-in"); },
    route: async () => {},
    routeWebSocket: async () => {},
    setDefaultTimeout() {},
  };
  return context;
}

describe("opening another application form", { concurrency: 1 }, () => {
  let restore;
  let latest;
  before(() => { restore = setHostResolver(async () => ["93.184.216.34"]); });
  beforeEach(() => {
    globalThis.__coHeadedBrowser = { isConnected: () => true, close: async () => {}, newContext: async () => (latest = standInWindow()) };
  });
  afterEach(() => {
    Date.now = now;
    clearTimeout(globalThis.__coIdleTimer);
    globalThis.__coIdleTimer = undefined;
    globalThis.__coHeadedBrowser = undefined;
    globalThis.__coApplySessions.clear();
  });
  after(() => {
    restore?.();
    rmSync(root, { recursive: true, force: true });
  });

  const open = async () => {
    const { id } = await openSession("https://jobs.example.test/form");
    assert.ok(id, "the form did not open");
    return { id, window: latest };
  };
  /** The clock jumps ahead and keeps running: code that waits by it still gets there. */
  const pass = (minutes) => {
    const ahead = Date.now() - now() + minutes * MINUTE;
    Date.now = () => now() + ahead;
  };

  test("leaves a form that was handed over open, however long ago that was", async () => {
    const mine = await open();
    await handoffSession(mine.id);
    pass(24 * 60);
    await open();
    assert.equal(mine.window.open, true);
  });

  test("leaves a form open while its answers are being written", async () => {
    const mine = await open();
    pass(110);
    await open();
    assert.equal(mine.window.open, true);
  });

  for (const name of Object.keys(routes)) {
    test(`counts from the last use, not from the opening: ${name}`, async () => {
      const mine = await open();
      pass(110);
      const res = await routes[name](new Request("http://fixture.invalid/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: mine.id }),
      }));
      await res.text();
      pass(110);
      await open();
      assert.equal(mine.window.open, true);
    });
  }

  test("closes a form that was left alone for more than two hours", async () => {
    const forgotten = await open();
    pass(121);
    const next = await open();
    assert.equal(forgotten.window.open, false);
    assert.equal(globalThis.__coApplySessions.has(forgotten.id), false);
    assert.equal(next.window.open, true);
  });

  test("forgets a handed-over form once the user has closed its window", async () => {
    const mine = await open();
    await handoffSession(mine.id);
    mine.window.open = false;
    const next = await open();
    assert.deepEqual([...globalThis.__coApplySessions.keys()], [next.id]);
  });
});
