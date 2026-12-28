import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import "../helpers/web-ts-alias-loader.mjs";
import { MAX_ADD_BATCH_BYTES, addInBatches, batchOffersForAdd, readAddOutcome, utf8Bytes } from "../../src/lib/explore-add-batches.mjs";

// "Add all" sends the whole addable list in one request, and a scan puts no
// ceiling on that list. These cases pin the batching that keeps every request
// inside the add route's own cap, and the sizes that make it necessary.

const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const PROVIDER = src("../../src/components/explore/explore-provider.tsx");
const ROUTE = src("../../src/app/api/explore/add/route.ts");

/** The cap the add route enforces, read from the route so a change to it shows up here. */
function routeCap() {
  const m = /const MAX_BODY_BYTES = (\d+) \* 1024 \* 1024/.exec(ROUTE);
  assert.ok(m, "the add route still declares MAX_BODY_BYTES");
  return Number(m[1]) * 1024 * 1024;
}

/** A discovered offer with the field widths a real greenhouse posting produces. */
const offer = (i) => ({
  url: `https://job-boards.greenhouse.io/acmecorporation/jobs/${4_000_000 + i}`,
  company: "Acme Corporation",
  title: "Senior Backend Engineer, Platform",
  location: "San Francisco, CA (Hybrid)",
  postedAt: "2026-11-28",
  ats: "greenhouse",
  source: "greenhouse-full",
  matchedKeyword: "backend",
  fit: { band: "strong", score: 82 },
});

const bodyBytes = (offers) => utf8Bytes(JSON.stringify({ offers }));

test("a list that fits goes in one batch", () => {
  const list = [offer(1), offer(2), offer(3)];
  const batches = batchOffersForAdd(list);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0], list);
});

test("no offers means no requests", () => {
  assert.deepEqual(batchOffersForAdd([]), []);
});

test("every batch is inside the budget, and the batches are the list in order", () => {
  const list = Array.from({ length: 5000 }, (_, i) => offer(i));

  const batches = batchOffersForAdd(list);

  assert.ok(batches.length > 1, `expected several batches, got ${batches.length}`);
  for (const batch of batches) assert.ok(bodyBytes(batch) <= MAX_ADD_BATCH_BYTES, `batch of ${bodyBytes(batch)} bytes`);
  assert.deepEqual(batches.flat(), list, "nothing dropped, nothing duplicated, order kept");
});

test("one request for a full scan's worth of offers is past the route's cap", () => {
  // The size that makes the batching necessary: 9 ATS sources x 150 companies is
  // the default sweep, and a few matching postings each fills this list.
  const list = Array.from({ length: 7000 }, (_, i) => offer(i));

  assert.ok(bodyBytes(list) > routeCap(), `${bodyBytes(list)} bytes in one body vs a ${routeCap()} byte cap`);
  assert.ok(MAX_ADD_BATCH_BYTES < routeCap(), "a batch never reaches the cap the route enforces");
  assert.equal(batchOffersForAdd(list).length, Math.ceil(bodyBytes(list) / MAX_ADD_BATCH_BYTES));
});

test("an offer bigger than the whole budget still gets a batch of its own", () => {
  const huge = { ...offer(0), note: "x".repeat(MAX_ADD_BATCH_BYTES + 1) };
  const list = [offer(1), huge, offer(2)];

  const batches = batchOffersForAdd(list);

  assert.equal(batches.length, 3, "the oversized offer travels alone");
  assert.deepEqual(batches[1], [huge]);
  assert.deepEqual(batches.flat(), list);
});

test("the provider sends batches through addInBatches and finalises in a finally", () => {
  assert.match(PROVIDER, /import\s*{\s*addInBatches,\s*batchOffersForAdd,\s*readAddOutcome\s*}\s*from\s*"@\/lib\/explore-add-batches\.mjs"/);
  assert.match(PROVIDER, /batches: batchOffersForAdd\(fresh\)/);
  // The body carries one batch, not the whole list.
  assert.match(PROVIDER, /JSON\.stringify\(\{ offers: batch \}\)/);
  // The loop lives in the tested module, so the finalisation cannot be skipped by
  // a rejection: it runs from the finally, and the count comes from the result.
  assert.match(PROVIDER, /const run = await addInBatches\(/);
  assert.match(PROVIDER, /} finally {/);
  assert.match(PROVIDER, /if \(total > 0\) \{/);
  assert.match(PROVIDER, /Added \{done\} of \{total\}; the rest did not go through\./);
});

// A later batch failing must not discard the batches that already landed. The
// loop is in the module so this is a real case, not a source check.
const batchOf = (n, from = 0) => Array.from({ length: n }, (_, i) => offer(from + i));

test("a batch that rejects keeps what the earlier batches added", async () => {
  const calls = [];
  const result = await addInBatches({
    batches: [batchOf(2), batchOf(2, 2), batchOf(2, 4)],
    post: async (batch) => {
      calls.push(batch.length);
      if (calls.length === 2) throw new TypeError("Failed to fetch");
      return { ok: true, added: batch.length };
    },
    onAdded: () => {},
  });

  assert.deepEqual(result, { added: 2, failure: { kind: "connection" } });
  assert.deepEqual(calls, [2, 2], "the batches after the failure are not sent");
});

test("a route refusal in a later batch keeps the count and carries the reason", async () => {
  let call = 0;
  const result = await addInBatches({
    batches: [batchOf(3), batchOf(3, 3)],
    post: async (batch) => (call++ === 0 ? { ok: true, added: batch.length } : { ok: false, status: 413, error: "too large" }),
    onAdded: () => {},
  });

  assert.deepEqual(result, { added: 3, failure: { kind: "route", status: 413, error: "too large" } });
});

test("onAdded sees every batch that went through, including one that wrote nothing", async () => {
  // A posting the core's dedup skipped is already in the pipeline, so its card
  // is marked too; the count is what says whether a row was really written, and
  // the caller refreshes on that (santifer on #8895).
  const seen = [];
  let call = 0;
  const result = await addInBatches({
    batches: [batchOf(2), batchOf(1, 2), batchOf(1, 3)],
    // The route added rows for the first batch only (the rest were already there).
    post: async (batch) => ({ ok: true, added: call++ === 0 ? batch.length : 0 }),
    onAdded: (batch) => seen.push(batch.length),
  });

  assert.deepEqual(seen, [2, 1, 1], "every accepted batch is announced");
  assert.equal(result.added, 2, "the count still reports only the rows written");
  assert.equal(result.failure, null);
});

test("onAdded does not see the batch that failed or the ones after it", async () => {
  const seen = [];
  let call = 0;
  const result = await addInBatches({
    batches: [batchOf(2), batchOf(1, 2), batchOf(1, 3)],
    post: async (batch) => (call++ === 1 ? { ok: false, status: 413, error: "too large" } : { ok: true, added: batch.length }),
    onAdded: (batch) => seen.push(batch.length),
  });

  assert.deepEqual(seen, [2], "only the batch before the refusal is announced");
  assert.deepEqual(result.failure, { kind: "route", status: 413, error: "too large" });
});

test("a first batch that fails reports nothing added", async () => {
  const result = await addInBatches({
    batches: [batchOf(2)],
    post: async () => {
      throw new Error("offline");
    },
  });
  assert.deepEqual(result, { added: 0, failure: { kind: "connection" } });
});

// The route's writers prefer these two paths over the root when they are set,
// so CAREER_OPS_ROOT does not redirect them: a `npm test` that inherited either
// would append the fixture offers to the user's own pipeline and scan history,
// and the change would outlive the temporary root (CodeRabbit on #8895).
const ISOLATED_ENV = [
  "CAREER_OPS_ROOT",
  "CAREER_OPS_CODE_ROOT",
  "CAREER_OPS_PROFILE",
  "CAREER_OPS_PIPELINE",
  "CAREER_OPS_SCAN_HISTORY",
];

test("one request carrying the whole list adds nothing at all", async () => {
  // What the client did before the batching: the route refuses the body, so the
  // user's "Add all" of a large scan added none of it.
  const { POST } = await import("../../src/app/api/explore/add/route.ts");
  const root = mkdtempSync(path.join(tmpdir(), "explore-add-single-"));
  const names = ISOLATED_ENV;
  const previous = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  // Unset as well as saved: the writers prefer these two over the root, so a
  // value inherited from `npm test` would take the fixture offers outside the
  // temporary root and leave them there after the cleanup (CodeRabbit on #8895).
  delete process.env.CAREER_OPS_PROFILE;
  delete process.env.CAREER_OPS_PIPELINE;
  delete process.env.CAREER_OPS_SCAN_HISTORY;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
  try {
    const list = Array.from({ length: 7000 }, (_, i) => offer(i));
    assert.ok(bodyBytes(list) > routeCap(), "the body is past the route's cap");

    const req = new Request("http://localhost/api/explore/add", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ offers: list }),
    });
    const res = await POST(req);

    assert.equal(res.status, 400);
    assert.equal((await res.json()).added, 0);
  } finally {
    for (const n of names) {
      if (previous[n] === undefined) delete process.env[n];
      else process.env[n] = previous[n];
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("a batched add lands every offer through the real route", async () => {
  const { POST } = await import("../../src/app/api/explore/add/route.ts");
  const root = mkdtempSync(path.join(tmpdir(), "explore-add-batches-"));
  const names = ISOLATED_ENV;
  const previous = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  // Unset as well as saved: the writers prefer these two over the root, so a
  // value inherited from `npm test` would take the fixture offers outside the
  // temporary root and leave them there after the cleanup (CodeRabbit on #8895).
  delete process.env.CAREER_OPS_PROFILE;
  delete process.env.CAREER_OPS_PIPELINE;
  delete process.env.CAREER_OPS_SCAN_HISTORY;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
  try {
    const list = Array.from({ length: 30 }, (_, i) => offer(i));
    // A budget this small forces several requests out of one list.
    const batches = batchOffersForAdd(list, 4 * 1024);
    assert.ok(batches.length > 1, "the list is split");

    let added = 0;
    for (const batch of batches) {
      const req = new Request("http://localhost/api/explore/add", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ offers: batch }),
      });
      const res = await POST(req);
      const d = await res.json();
      assert.equal(res.status, 200, JSON.stringify(d));
      added += d.added ?? 0;
    }

    assert.equal(added, list.length, "every offer in the list was added");
    const pipeline = readFileSync(path.join(root, "data", "pipeline.md"), "utf8");
    for (const o of list) assert.ok(pipeline.includes(o.url), `pipeline.md carries ${o.url}`);
  } finally {
    for (const n of names) {
      if (previous[n] === undefined) delete process.env[n];
      else process.env[n] = previous[n];
    }
    rmSync(root, { recursive: true, force: true });
  }
});

// A successful response has to carry a JSON body. A 200 whose body cannot be
// read is a batch that did not go through, not one that added nothing: counted
// as zero additions it reads as success, the error is cleared, and the later
// batches go out as if this one had landed.
test("a 200 whose body cannot be read fails the batch instead of counting zero", async () => {
  const broken = new Response("", { status: 200, headers: { "content-type": "application/json" } });
  await assert.rejects(() => readAddOutcome(broken));
});

test("a broken 200 stops the run and keeps what the earlier batches added", async () => {
  const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const sent = [];
  const result = await addInBatches({
    batches: [batchOf(2), batchOf(2, 2), batchOf(2, 4)],
    post: async (batch) => {
      sent.push(batch.length);
      return readAddOutcome(sent.length === 1
        ? json({ added: batch.length }, 200)
        : new Response("", { status: 200, headers: { "content-type": "application/json" } }));
    },
  });

  assert.deepEqual(result, { added: 2, failure: { kind: "connection" } });
  assert.deepEqual(sent, [2, 2], "the batches after the unreadable one are not sent");
});

test("a valid body still reports what the route added", async () => {
  const r = new Response(JSON.stringify({ added: 3 }), { status: 200, headers: { "content-type": "application/json" } });
  assert.deepEqual(await readAddOutcome(r), { ok: true, added: 3, status: 200, error: undefined, historyError: undefined });
});

test("a 200 carrying an error is still a failure", async () => {
  const r = new Response(JSON.stringify({ added: 0, error: "pipeline is locked" }), { status: 200, headers: { "content-type": "application/json" } });
  assert.equal((await readAddOutcome(r)).ok, false);
});

test("a refusal keeps the fallback body, so its reason still reads", async () => {
  const refused = new Response(JSON.stringify({ added: 0, error: "too large" }), { status: 413, headers: { "content-type": "application/json" } });
  assert.deepEqual(await readAddOutcome(refused), { ok: false, added: 0, status: 413, error: "too large", historyError: undefined });
  // A gateway error page is not JSON at all, and must not throw: the status
  // already says the batch failed.
  const html = new Response("<html>gateway</html>", { status: 502, headers: { "content-type": "text/html" } });
  assert.deepEqual(await readAddOutcome(html), { ok: false, added: 0, status: 502, error: undefined, historyError: undefined });
});

test("a failed scan-history write rides along without failing the add", async () => {
  const r = new Response(JSON.stringify({ added: 2, historyError: "scan-history.tsv is locked" }), { status: 200, headers: { "content-type": "application/json" } });
  const outcome = await readAddOutcome(r);
  assert.equal(outcome.ok, true, "the rows were written, so the add did not fail");
  assert.equal(outcome.added, 2);
  assert.equal(outcome.historyError, "scan-history.tsv is locked");
});

test("the provider reads the add response through readAddOutcome", () => {
  assert.match(PROVIDER, /import\s*{\s*addInBatches,\s*batchOffersForAdd,\s*readAddOutcome\s*}\s*from\s*"@\/lib\/explore-add-batches\.mjs"/);
  assert.match(PROVIDER, /const outcome = await readAddOutcome\(r\);/);
  // The exact inline parse the add flow used to run, so this cannot pass on the
  // old code: it swallowed a successful response's body failure into `{}`.
  assert.doesNotMatch(PROVIDER, /const d = \(await r\.json\(\)\.catch\(\(\) => \(\{\}\)\)\) as \{ added\?: number; error\?: string \};/);
});
