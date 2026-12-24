// Explore's "Add to pipeline" answers with the rows the core's appendToPipeline()
// really wrote (it returns that count since #7740), not with how many offers
// were sent. A posting the scanner's dedup drops was never written, so it must
// not come back as added.
//
// Driven for real: pipeline.ts under the @/ loader, the code root is this
// checkout (so the real scan.mjs writes), and the data root is a temp directory.
//
// Run (from web/, as `npm test` does):  node --experimental-strip-types --test tests/lib/explore-add-count.test.mjs

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const WEB = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const dataRoot = mkdtempSync(join(tmpdir(), "co-explore-add-count-"));
let addOffersToPipeline;

before(async () => {
  process.env.CAREER_OPS_CODE_ROOT = dirname(WEB);
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = "";
  // These point past the data root.
  for (const name of ["CAREER_OPS_PIPELINE", "CAREER_OPS_SCAN_HISTORY", "CAREER_OPS_PORTALS"]) delete process.env[name];
  ({ addOffersToPipeline } = await import("../../src/lib/core/pipeline.ts"));
});

// Not restored: this file has its own process, and a write after a failed test
// must not reach the shell's real data root.
after(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

const rows = (needle) => readFileSync(join(dataRoot, "data", "pipeline.md"), "utf8")
  .split("\n").filter((line) => line.startsWith("- [ ] ") && line.includes(needle)).length;

const offer = (id) => ({ url: `https://jobs.ashbyhq.com/acme/${id}`, company: "Acme", title: "Engineer", location: "" });

test("a posting already in the pipeline is not reported as added again", async () => {
  assert.deepEqual(await addOffersToPipeline([offer("1111")]), { added: 1 });
  assert.deepEqual(await addOffersToPipeline([offer("1111")]), { added: 0 });
  assert.equal(rows("/acme/1111"), 1);
});

test("a mixed batch counts only the new rows", async () => {
  // Seeded here, so the test holds on its own (--test-name-pattern) too.
  await addOffersToPipeline([offer("3333")]);
  const sameJobOtherLink = { ...offer("3333"), url: "https://jobs.ashbyhq.com/acme/3333/?utm_source=x" };
  assert.deepEqual(await addOffersToPipeline([sameJobOtherLink, offer("4444")]), { added: 1 });
  assert.equal(rows("/acme/3333"), 1);
  assert.equal(rows("/acme/4444"), 1);
});

/** A data root of its own, with a folder where one of the two files belongs. */
function rootWithFolderAt(t, file) {
  const root = mkdtempSync(join(tmpdir(), "co-explore-add-blocked-"));
  mkdirSync(join(root, "data", file), { recursive: true });
  process.env.CAREER_OPS_ROOT = root;
  t.after(() => {
    process.env.CAREER_OPS_ROOT = dataRoot;
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test("a role that was saved counts as added when only the scan history fails", async (t) => {
  const root = rootWithFolderAt(t, "scan-history.tsv");
  const { historyError, ...result } = await addOffersToPipeline([offer("5555")]);
  assert.deepEqual(result, { added: 1 }, "the add itself did not fail");
  assert.ok(historyError, "but the history failure is reported");
  assert.match(readFileSync(join(root, "data", "pipeline.md"), "utf8"), /^- \[ \] .*\/acme\/5555/m);

  // Sent again once the history can be written: no second row, and the history
  // line that was missing.
  rmSync(join(root, "data", "scan-history.tsv"), { recursive: true });
  assert.deepEqual(await addOffersToPipeline([offer("5555")]), { added: 0 });
  const lines = (file) => readFileSync(join(root, "data", file), "utf8").split("\n").filter((line) => line.includes("/acme/5555")).length;
  assert.deepEqual([lines("pipeline.md"), lines("scan-history.tsv")], [1, 1]);
});

test("an add whose pipeline write fails is still an error", async (t) => {
  rootWithFolderAt(t, "pipeline.md");
  const { error, ...result } = await addOffersToPipeline([offer("6666")]);
  assert.deepEqual(result, { added: 0 });
  assert.ok(error);
});

// Explore's own addToPipeline callback, taken from the provider and run with
// stand-ins for React's state, so the test sees what a user would.
function explore() {
  const provider = readFileSync(join(WEB, "src", "components", "explore", "explore-provider.tsx"), "utf8");
  const source = /const addToPipeline = useCallback\((async [\s\S]*?\n  \}), \[added, historyMissing, router\]\);/.exec(provider)?.[1];
  assert.ok(source, "addToPipeline changed shape; update this test");
  const code = stripTypeScriptTypes(`const add = ${source};`);
  const state = { added: new Set(), historyMissing: [], error: null, refreshed: 0, sent: [] };
  const ids = (offers) => offers.map((o) => o.url.split("/").pop());
  const add = async (offers, answer) => {
    const stubs = {
      added: state.added,
      historyMissing: state.historyMissing,
      setAdding: () => {},
      setAdded: (next) => { state.added = next(state.added); },
      setHistoryMissing: (next) => { state.historyMissing = next(state.historyMissing); },
      setError: (error) => { state.error = error; },
      msg: (text) => text,
      rawMsg: (text) => text,
      router: { refresh: () => { state.refreshed += 1; } },
      window: undefined,
      fetch: async (_url, { body }) => { state.sent.push(ids(JSON.parse(body).offers)); return Response.json(answer); },
    };
    return new Function(...Object.keys(stubs), `${code}\nreturn add;`)(...Object.values(stubs))(offers);
  };
  return { state, add, missing: () => ids(state.historyMissing), marked: (o) => state.added.has(o.url) };
}

test("Explore marks a saved role as added, and keeps it for another try at the history", async () => {
  const { state, add, missing, marked } = explore();
  assert.equal(await add([offer("a")], { added: 1, historyError: "disk full" }), 1);
  assert.deepEqual([marked(offer("a")), missing(), state.error, state.refreshed], [true, ["a"], null, 1]);

  // Another add that works doesn't hide that the first is still missing.
  await add([offer("b")], { added: 1 });
  assert.deepEqual([marked(offer("b")), missing()], [true, ["a"]]);

  // Try again: still failing keeps it once, working clears it.
  await add(state.historyMissing, { added: 0, historyError: "disk full" });
  assert.deepEqual(missing(), ["a"]);
  await add(state.historyMissing, { added: 0, error: "locked" });
  assert.deepEqual([missing(), state.error], [["a"], "locked"]);
  await add(state.historyMissing, { added: 0 });
  assert.deepEqual([missing(), state.error], [[], null]);
  assert.deepEqual(state.sent, [["a"], ["b"], ["a"], ["a"], ["a"]]);

  // With nothing missing, an added role is not sent again.
  await add([offer("a")], { added: 0 });
  assert.equal(state.sent.length, 5);
});

test("Explore keeps a role whose add failed as not added", async () => {
  const { state, add, missing, marked } = explore();
  assert.equal(await add([offer("c")], { added: 0, error: "locked" }), 0);
  assert.deepEqual([marked(offer("c")), missing(), state.error, state.refreshed], [false, [], "locked", 0]);
});
