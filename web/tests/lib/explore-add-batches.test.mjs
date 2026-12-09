import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import "../helpers/web-ts-alias-loader.mjs";
import { MAX_ADD_BATCH_BYTES, batchOffersForAdd, utf8Bytes } from "../../src/lib/explore-add-batches.mjs";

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

test("the provider sends batches, keeps what landed, and says how far it got", () => {
  assert.match(PROVIDER, /import\s*{\s*batchOffersForAdd\s*}\s*from\s*"@\/lib\/explore-add-batches\.mjs"/);
  assert.match(PROVIDER, /const batches = batchOffersForAdd\(fresh\)/);
  assert.match(PROVIDER, /for \(const batch of batches\)/);
  // The body carries one batch, not the whole list.
  assert.match(PROVIDER, /JSON\.stringify\(\{ offers: batch \}\)/);
  // A failed batch stops the loop but keeps the count, and the message says so.
  assert.match(PROVIDER, /break;/);
  assert.match(PROVIDER, /Added \{done\} of \{total\}; the rest did not go through\./);
});

test("one request carrying the whole list adds nothing at all", async () => {
  // What the client did before the batching: the route refuses the body, so the
  // user's "Add all" of a large scan added none of it.
  const { POST } = await import("../../src/app/api/explore/add/route.ts");
  const root = mkdtempSync(path.join(tmpdir(), "explore-add-single-"));
  const names = ["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_PROFILE"];
  const previous = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  delete process.env.CAREER_OPS_PROFILE;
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
  const names = ["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_PROFILE"];
  const previous = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  delete process.env.CAREER_OPS_PROFILE;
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
