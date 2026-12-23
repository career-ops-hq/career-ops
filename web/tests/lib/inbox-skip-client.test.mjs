import assert from "node:assert/strict";
import { test } from "node:test";
import { createInboxSkipActions, durabilityNotice, holdSkipChain, queueInboxSkip, reconcileSkipped, reportSkipRejections, restoreSkippedUrls } from "../../src/lib/inbox-skip-client.mjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

test("a failed skip is reported before the rest of the batch settles", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const seen = [];
  const done = reportSkipRejections([
    Promise.reject(new Error("skip failed")),
    pending,
  ], (index) => { seen.push(index); });
  await Promise.resolve();
  assert.deepEqual(seen, [0]);
  release();
  await done;
  assert.deepEqual(seen, [0]);
});

test("a restored url is unhidden before the rest of the undo batch settles", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const restored = [];
  const alpha = "https://example.com/fixture-alpha";
  const beta = "https://example.com/fixture-beta";
  const done = restoreSkippedUrls([alpha, beta], (url) => url === alpha ? Promise.resolve() : pending, (url) => {
    restored.push(url);
  });
  for (let i = 0; i < 8 && restored.length === 0; i += 1) await Promise.resolve();
  assert.deepEqual(restored, [alpha]);
  release();
  await done;
  assert.deepEqual(restored, [alpha, beta]);
});

test("a failed restore still reports the urls that succeeded", async () => {
  const restored = [];
  await assert.rejects(restoreSkippedUrls(
    ["https://example.com/fixture-alpha", "https://example.com/fixture-beta"],
    (url) => url.endsWith("alpha") ? Promise.resolve() : Promise.reject(new Error("Pipeline busy")),
    (url) => { restored.push(url); },
  ), /Pipeline busy/);
  assert.deepEqual(restored, ["https://example.com/fixture-alpha"]);
});

const url = "https://example.com/fixture-alpha";
const ok = (done) => Response.json({ ok: true, done, matched: 1, changed: 1 });

test("a Skip failure is suppressed after Undo is requested, even while Undo is pending", async () => {
  let rejectSkip;
  let resolveUndo;
  let undoFinished = false;
  const skip = new Promise((_, reject) => { rejectSkip = reject; });
  const undo = new Promise((resolve) => { resolveUndo = resolve; });
  const failures = [];
  const actions = createInboxSkipActions((done) => done ? skip : undo, (error) => failures.push(error));
  const skipped = actions.skip();
  const restored = actions.undo().then(() => { undoFinished = true; });
  rejectSkip(new Error("Skip failed"));
  await skipped; // the rejection handler has completed; Undo is still unresolved
  assert.equal(undoFinished, false);
  assert.deepEqual(failures, []);
  resolveUndo();
  await restored;
  assert.equal(undoFinished, true);
  assert.deepEqual(failures, []);
});

test("Skip failures still surface when Undo was not requested for that action", async () => {
  const failure = new Error("Skip failed");
  const failures = [];
  const actions = createInboxSkipActions(async () => { throw failure; }, (error) => failures.push(error));
  await actions.skip();
  assert.deepEqual(failures, [failure]);
});

test("Skip and Undo use the existing endpoint and are serialized per URL", async () => {
  const chains = new Map();
  const writes = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const request = async (endpoint, options) => {
    assert.equal(endpoint, "/api/inbox/skip");
    assert.equal(options.method, "POST");
    assert.equal(options.headers["Content-Type"], "application/json");
    const body = JSON.parse(options.body);
    assert.equal(body.url, url);
    writes.push(body.done);
    if (body.done) await gate;
    return ok(body.done);
  };
  const skip = queueInboxSkip(chains, url, true, request);
  const undo = queueInboxSkip(chains, url, false, request);
  await Promise.resolve();
  assert.deepEqual(writes, [true]);
  release();
  await Promise.all([skip, undo]);
  assert.deepEqual(writes, [true, false]);
  await Promise.resolve();
  assert.equal(chains.size, 0);
});

test("a failed Undo rejects visibly without preventing a retry", async () => {
  const chains = new Map();
  const failure = queueInboxSkip(chains, url, false, async () => Response.json({ error: "Pipeline busy" }, { status: 409 }));
  const retry = queueInboxSkip(chains, url, false, async () => ok(false));
  await assert.rejects(failure, /Pipeline busy/);
  await retry;
});

test("a failed Skip does not prevent an already queued Undo", async () => {
  const chains = new Map();
  const skip = queueInboxSkip(chains, url, true, async () => { throw new Error("offline"); });
  const undo = queueInboxSkip(chains, url, false, async () => ok(false));
  await assert.rejects(skip, /offline/);
  await undo;
});

test("a slow posting does not block an independent posting", async () => {
  const chains = new Map();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = queueInboxSkip(chains, url, true, async () => { await gate; return ok(true); });
  await queueInboxSkip(chains, "https://example.com/fixture-beta", true, async () => ok(true));
  release();
  await first;
});

test("HTTP and network failures remain errors", async () => {
  await assert.rejects(queueInboxSkip(new Map(), url, false, async () => new Response("unavailable", { status: 503 })), /Could not save/);
  await assert.rejects(queueInboxSkip(new Map(), url, false, async () => { throw new Error("offline"); }), /offline/);
});

for (const body of [null, {}, { ok: false }, { ok: true }, { ok: true, done: true }]) {
  test(`Undo requires confirmed success: ${JSON.stringify(body)}`, async () => {
    await assert.rejects(queueInboxSkip(new Map(), url, false, async () => Response.json(body)), /Could not confirm/);
  });
}

test("an undo that names a row sends it; a plain toggle sends no row", async () => {
  const seen = [];
  const request = async (endpoint, options) => {
    const body = JSON.parse(options.body);
    seen.push(body);
    return ok(body.done);
  };
  const row = "- [x] https://example.com/fixture-alpha | Acme | Platform Engineer";
  await queueInboxSkip(new Map(), url, false, request, { row });
  await queueInboxSkip(new Map(), url, false, request);
  assert.deepEqual(seen, [{ url, done: false, row }, { url, done: false }]);
});

test("a durability warning is a committed change, not a failure", async () => {
  const warning = "rename landed, directory sync failed";
  const result = await queueInboxSkip(new Map(), url, false, async () => Response.json({
    ok: true, done: false, matched: 1, changed: 1, durabilityError: warning,
  }));
  assert.equal(result, warning);
  assert.equal(await queueInboxSkip(new Map(), url, false, async () => ok(false)), undefined);
});

test("holding a posting's chain waits every later write for the whole operation", async () => {
  const chains = new Map();
  const writes = [];
  const { release, ready } = holdSkipChain(chains, url);
  await ready;
  const skip = queueInboxSkip(chains, url, true, async (endpoint, options) => {
    const body = JSON.parse(options.body);
    writes.push(body.done);
    return ok(body.done);
  });
  const other = queueInboxSkip(chains, "https://example.com/fixture-beta", true, async () => ok(true));
  await Promise.resolve();
  await other;
  assert.deepEqual(writes, [], "a skip for the held posting waits");
  release();
  await skip;
  assert.deepEqual(writes, [true]);
  await Promise.resolve();
  assert.equal(chains.size, 0, "the hold and the write leave no chain behind");
});

test("a write held behind a hold still runs after the hold is released, and the chain stays usable", async () => {
  const chains = new Map();
  const seen = [];
  const { release } = holdSkipChain(chains, url);
  const first = queueInboxSkip(chains, url, true, async () => { seen.push(1); return ok(true); });
  const second = queueInboxSkip(chains, url, false, async () => { seen.push(2); return ok(false); });
  assert.deepEqual(seen, []);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(seen, [1, 2]);
  await Promise.resolve();
  assert.equal(chains.size, 0);
});

test("the hold hands back the queue the posting already had, taken before the hold", async () => {
  const chains = new Map();
  const order = [];
  let finishSkip;
  // A Skip already in flight for this posting when the undo takes the chain.
  const earlier = queueInboxSkip(chains, url, true, () => new Promise((resolve) => {
    finishSkip = () => { order.push("skip"); resolve(ok(true)); };
  }));
  const { release, ready } = holdSkipChain(chains, url);
  let undoStarted = false;
  const undo = ready.then(() => { undoStarted = true; order.push("undo"); });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(undoStarted, false, "the undo waits for the Skip queued before it");
  finishSkip();
  await earlier;
  await undo;
  assert.deepEqual(order, ["skip", "undo"], "the earlier Skip closes its row first");
  release();
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  assert.equal(chains.size, 0);
});

test("a durability warning becomes one sentence the callers show beside the committed change", () => {
  assert.equal(durabilityNotice(undefined), "");
  assert.equal(durabilityNotice(""), "");
  assert.equal(
    durabilityNotice("EIO: i/o error, fsync"),
    "The row changed, but the pipeline file could not be synced to disk: EIO: i/o error, fsync",
  );
});

test("a restored Skip marker stays only while the pipeline still holds its row closed", () => {
  const closedRow = "https://example.com/fixture-closed";
  const reopenedRow = "https://example.com/fixture-reopened";
  const goneRow = "https://example.com/fixture-gone";
  const kept = reconcileSkipped([closedRow, reopenedRow, goneRow], [
    { url: closedRow, done: true },
    { url: reopenedRow, done: false },
  ]);
  assert.deepEqual([...kept], [closedRow]);
});

test("a marker matches the row's stored URL spelling, as the writer matches it", () => {
  const plain = "https://example.com/fixture-[bracket]";
  const stored = "https://example.com/fixture-\\[bracket\\]";
  assert.deepEqual([...reconcileSkipped([plain], [{ url: stored, done: true }])], [plain]);
});

test("a pipeline read that gave no list keeps nothing hidden", () => {
  const url = "https://example.com/fixture-closed";
  assert.equal(reconcileSkipped([url], null).size, 0);
  assert.equal(reconcileSkipped([url], undefined).size, 0);
  assert.equal(reconcileSkipped([url], []).size, 0);
  assert.equal(reconcileSkipped([url], [{ url, done: true }]).has(url), true);
});

test("Explore restores Skip markers through that reconciliation", () => {
  const provider = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../src/components/explore/explore-provider.tsx"), "utf8");
  assert.match(provider, /fetch\("\/api\/pipeline"\)/);
  assert.match(provider, /reconcileSkipped\(restoredSkipped,/);
});
