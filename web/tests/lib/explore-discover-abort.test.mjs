// Discover used to abort itself: history.replaceState of the filter URL is a
// Next.js navigation, which cancels POST /api/explore; AbortError was then
// painted as failed/empty. These files are TypeScript, so this reads source
// the way core-writer-await.test.mjs does.
//
// Run:  node --test tests/lib/explore-discover-abort.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import fs from "node:fs";
import os from "node:os";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter, getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import "../helpers/web-ts-alias-loader.mjs";

const { POST } = await import("../../src/app/api/explore/route.ts");
const { runDiscovery } = await import("../../src/lib/core/scan.ts");
const { DEFAULT_FILTERS } = await import("../../src/lib/explore.ts");

function scannerFixture(t, { stubborn = false } = {}) {
  const root = fs.mkdtempSync(join(os.tmpdir(), "co-discovery-abort-"));
  fs.writeFileSync(join(root, "scan-ats-full.mjs"), "// --json capHit\n");
  const previous = [process.env.CAREER_OPS_ROOT, process.env.CAREER_OPS_CODE_ROOT];
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = root;
  const originalSpawn = childProcess.spawn;
  const children = [];
  childProcess.spawn = (_bin, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.args = args;
    child.portals = options.env.CAREER_OPS_PORTALS;
    child.kills = [];
    child.kill = (signal) => {
      child.kills.push(signal);
      if (!stubborn) queueMicrotask(() => child.emit("close", null, signal));
      return true;
    };
    children.push(child);
    return child;
  };
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
    for (const [i, key] of ["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT"].entries()) {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return children;
}

const abortFilters = { ...DEFAULT_FILTERS, ats: ["greenhouse", "lever"] };

for (const mode of ["request", "body"]) {
  test(`ordinary discovery stops every child on ${mode} cancellation`, async (t) => {
    const children = scannerFixture(t);
    const abort = new AbortController();
    const request = new Request("http://fixture.invalid/api/explore", {
      method: "POST", signal: abort.signal, body: JSON.stringify(abortFilters),
    });
    const response = await POST(request);
    assert.equal(children.length, 2);
    assert.ok(children.every((child) => fs.existsSync(child.portals)));
    if (mode === "request") {
      abort.abort();
      await response.text();
    } else {
      await response.body.cancel();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(children.map((child) => child.kills), [["SIGTERM"], ["SIGTERM"]]);
    assert.ok(children.every((child) => !fs.existsSync(child.portals)));
    assert.equal(getEventListeners(request.signal, "abort").length, 0);
  });
}

test("already-aborted discovery creates no children and removes its request listener", async (t) => {
  const children = scannerFixture(t);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(runDiscovery(abortFilters, () => {}, abort.signal), { name: "AbortError" });
  const request = new Request("http://fixture.invalid/api/explore", {
    method: "POST", signal: abort.signal, body: JSON.stringify(abortFilters),
  });
  const response = await POST(request);
  assert.equal(await response.text(), "");
  assert.equal(children.length, 0);
  assert.equal(getEventListeners(request.signal, "abort").length, 0);
});

test("abort escalates and settles even when a child never closes its pipes", async (t) => {
  const children = scannerFixture(t, { stubborn: true });
  const originalTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) => originalTimeout(callback, delay === 5000 ? 5 : delay, ...args);
  t.after(() => { globalThis.setTimeout = originalTimeout; });
  const abort = new AbortController();
  const pending = runDiscovery(abortFilters, () => {}, abort.signal);
  abort.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(children.map((child) => child.kills), [["SIGTERM", "SIGKILL"], ["SIGTERM", "SIGKILL"]]);
  assert.ok(children.every((child) => child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed));
  assert.ok(children.every((child) => !fs.existsSync(child.portals)));
  assert.equal(getEventListeners(abort.signal, "abort").length, 0);
});

test("successful discovery merges fanout results and detaches abort listeners", async (t) => {
  const children = scannerFixture(t);
  const abort = new AbortController();
  const events = [];
  const pending = runDiscovery(abortFilters, (event) => events.push(event), abort.signal);
  assert.equal(children.length, 2);
  for (const [index, child] of children.entries()) {
    child.stdout.write(JSON.stringify({ offers: [{ company: "Fixture", title: "Engineer", url: `https://fixture.invalid/${index}` }], companiesScanned: 1 }));
    child.emit("close", 0, null);
  }
  const offers = await pending;
  assert.equal(offers.length, 2);
  assert.equal(events.find((event) => event.kind === "summary").companiesScanned, 2);
  assert.ok(children.every((child) => !fs.existsSync(child.portals)));
  assert.equal(getEventListeners(abort.signal, "abort").length, 0);
  abort.abort();
  assert.ok(children.every((child) => child.kills.length === 0));
});

for (const cancelled of [false, true]) {
  test(`forced shutdown ${cancelled ? "discards cancelled" : "preserves timed-out"} buffered JSON`, async (t) => {
    const children = scannerFixture(t, { stubborn: true });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const abort = new AbortController();
    const events = [];
    const pending = runDiscovery(abortFilters, (event) => events.push(event), abort.signal);
    t.mock.timers.tick(230_000);
    for (const [index, child] of children.entries()) {
      assert.deepEqual(child.kills, ["SIGTERM"]);
      child.stdout.write(JSON.stringify({ offers: [{ company: "Fixture", title: "Engineer", url: `https://fixture.invalid/${index}` }], companiesScanned: 3, unreachableBoards: 1 }));
    }
    if (cancelled) abort.abort();
    t.mock.timers.tick(5_000);
    if (cancelled) {
      await assert.rejects(pending, { name: "AbortError" });
      assert.equal(events.length, 0);
    } else {
      const offers = await pending;
      assert.deepEqual(offers.map((offer) => offer.url), ["https://fixture.invalid/0", "https://fixture.invalid/1"]);
      const summary = events.find((event) => event.kind === "summary");
      assert.equal(summary.companiesScanned, 6);
      assert.equal(summary.unreachable, 2);
      assert.deepEqual(summary.incomplete, abortFilters.ats);
      assert.ok(events.some((event) => event.kind === "error" && /didn't finish within 230s/i.test(event.message)));
    }
    assert.deepEqual(children.map((child) => child.kills), [["SIGTERM", "SIGKILL"], ["SIGTERM", "SIGKILL"]]);
    assert.ok(children.every((child) => child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed));
    assert.ok(children.every((child) => !fs.existsSync(child.portals)));
    assert.equal(getEventListeners(abort.signal, "abort").length, 0);
    const eventCount = events.length;
    for (const child of children) child.emit("close", null, "SIGKILL");
    assert.equal(events.length, eventCount);
  });
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const provider = readFileSync(join(ROOT, "components/explore/explore-provider.tsx"), "utf8");
const scan = readFileSync(join(ROOT, "lib/core/scan.ts"), "utf8");
const route = readFileSync(join(ROOT, "app/api/explore/route.ts"), "utf8");
const scanArgs = readFileSync(join(ROOT, "lib/core/scan-args.mjs"), "utf8");

// The body of one `const <name> = useCallback(async () => { ... }, [...])`.
// Self-checking: a rename fails here instead of matching nothing below.
function callbackBody(name) {
  const head = `const ${name} = useCallback(async`;
  const start = provider.indexOf(head);
  assert.ok(start >= 0, `explore-provider.tsx: could not find the ${name} callback. Update this extractor.`);
  const next = provider.indexOf("= useCallback(", start + head.length);
  const body = provider.slice(start, next < 0 ? undefined : next);
  assert.ok(body.length > 500, `explore-provider.tsx: the ${name} callback came back nearly empty. Update this extractor.`);
  return body;
}

test("the filter URL is written once, in a helper, never inline in a run", () => {
  const writes = provider.match(/history\.replaceState\s*\(/g) ?? [];
  assert.equal(writes.length, 1, "exactly one replaceState: the writeSearchUrl helper");
  assert.doesNotMatch(callbackBody("discover"), /replaceState\s*\(/);
  assert.doesNotMatch(callbackBody("discoverAI"), /replaceState\s*\(/);
});

test("Discover writes the filter URL after the stream has settled, not before", () => {
  const body = callbackBody("discover");
  const request = body.indexOf('postNdjsonXhr("/api/explore"');
  const settled = body.indexOf("} catch (e) {", request);
  const write = body.indexOf("writeSearchUrl(filtersToParams(f))");
  assert.ok(request >= 0 && settled > request, "the stream is read inside a try/catch");
  assert.ok(write >= 0, "the filter URL is written (a finished search stays shareable)");
  assert.ok(write > settled, "writing the URL while the request is in flight aborts it");
  assert.equal(body.split("writeSearchUrl(").length - 1, 1, "written once per run");
});

test("AI hunt writes its URL after the stream has settled, not before", () => {
  const body = callbackBody("discoverAI");
  const request = body.indexOf('fetch("/api/explore/ai"');
  assert.ok(request >= 0, "the hunt request is found");
  let at = body.indexOf("writeSearchUrl(");
  assert.ok(at >= 0, "the AI search URL is written");
  for (; at >= 0; at = body.indexOf("writeSearchUrl(", at + 1)) {
    assert.ok(at > request, "no URL write before the hunt request is sent");
  }
  // The catch that settles the request, not the one inside it that only words a cut-off stream.
  const settled = body.indexOf("aborted = isAbortError(e)", request);
  assert.ok(settled > request, "the hunt request is settled in a catch that tells an abort apart");
  assert.ok(body.indexOf("writeSearchUrl(aiToParams(intent))", settled) > settled);
});

test("a settled run publishes its URL only while it still owns the generation", () => {
  for (const name of ["discover", "discoverAI"]) {
    const body = callbackBody(name);
    let at = body.indexOf("writeSearchUrl(");
    assert.ok(at >= 0, `${name} writes its URL when the run settles`);
    for (; at >= 0; at = body.indexOf("writeSearchUrl(", at + 1)) {
      const guard = body.lastIndexOf(".owns(", at);
      assert.ok(guard >= 0 && at - guard < 220, `${name} checks ownership on this write`);
    }
  }
  const setMode = provider.slice(provider.indexOf("const setMode = useCallback"));
  assert.match(setMode, /invalidate\(\)/);
  assert.match(provider, /createRunOwner/);
});

test("AbortError is classified as interrupted, not assigned as a scan failure", () => {
  assert.match(provider, /isAbortError/);
  assert.match(provider, /postNdjsonXhr/);
  assert.doesNotMatch(
    provider,
    /catch \(e\) \{\s*sawError = e instanceof Error/,
    "the catch must not treat AbortError as a failed scan",
  );
  assert.match(
    callbackBody("discover"),
    /aborted\s*(?:\?\s*"Discover was interrupted|\)\s*\{\s*sawError\s*=\s*msg\("Discover was interrupted)/,
  );
  assert.doesNotMatch(provider, /saved matches/i, "an interrupted Discover saved nothing: do not send the user to look for it");
});

test("Discover writes nothing to pipeline.md: only the offers the user picks are added", () => {
  // The scan route streams what it found and stops there.
  assert.doesNotMatch(route, /addOffersToPipeline|core\/pipeline|appendToPipeline|appendToScanHistory/);
  assert.doesNotMatch(route, /\bafter\s*\(/, "no work after the response: a dropped client must not turn into a silent save");
  assert.doesNotMatch(scan, /addOffersToPipeline|core\/pipeline|appendToPipeline|appendToScanHistory/);
  assert.match(scan, /scannerArgs\(/, "the scanner child takes its flags from scan-args.mjs");
  assert.match(scanArgs, /"--dry-run"/, "the scanner child stays a dry run");

  // The writer is the explicit "Add to pipeline" route, fed by the user's pick.
  const addRoute = readFileSync(join(ROOT, "app/api/explore/add/route.ts"), "utf8");
  assert.match(addRoute, /addOffersToPipeline\(offers\)/);

  // And the client never marks an offer as added from a scan event.
  assert.doesNotMatch(provider, /savedUrls/);
  assert.doesNotMatch(callbackBody("discover"), /setAdded\(/);
  assert.equal(provider.split('fetch("/api/explore/add"').length - 1, 1, "addToPipeline is the only caller of the add route");
});

test("the scanner budget is the configured one, with no floor over it", () => {
  assert.match(scan, /const timeoutMs = readScanTimeoutMs\(\);/);
  assert.doesNotMatch(scan, /Math\.max\(\s*readScanTimeoutMs/, "a scan.timeout_seconds below a floor would be silently ignored");
  assert.match(scan, /parseScanJsonStdout/);
});
