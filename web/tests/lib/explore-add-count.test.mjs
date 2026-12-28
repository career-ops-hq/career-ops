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
import { addInBatches, batchOffersForAdd, readAddOutcome } from "../../src/lib/explore-add-batches.mjs";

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
});

test("an add whose pipeline write fails is still an error", async (t) => {
  rootWithFolderAt(t, "pipeline.md");
  const { error, ...result } = await addOffersToPipeline([offer("6666")]);
  assert.deepEqual(result, { added: 0 });
  assert.ok(error);
});

// Explore's own addToPipeline callback, taken from the provider and run with
// stand-ins for React's setters, so the test sees what a user would.
async function addInExplore(answer) {
  const provider = readFileSync(join(WEB, "src", "components", "explore", "explore-provider.tsx"), "utf8");
  const source = /const addToPipeline = useCallback\((async [\s\S]*?\n  \}), \[added, router\]\);/.exec(provider)?.[1];
  assert.ok(source, "addToPipeline changed shape; update this test");
  const seen = { added: new Set(), refreshed: 0, error: undefined };
  const stubs = {
    added: new Set(),
    setAdding: () => {},
    setAdded: (next) => { seen.added = next(seen.added); },
    setError: (error) => { seen.error = error; },
    msg: (text) => text,
    rawMsg: (text) => text,
    router: { refresh: () => { seen.refreshed += 1; } },
    window: undefined,
    fetch: async () => Response.json(answer),
    // The provider adds in bounded batches through these; the real ones are
    // passed so the batching path is what this test drives.
    addInBatches,
    batchOffersForAdd,
    readAddOutcome,
  };
  const code = stripTypeScriptTypes(`const add = ${source};`);
  const add = new Function(...Object.keys(stubs), `${code}\nreturn add;`)(...Object.values(stubs));
  const count = await add([offer("7777")]);
  return { count, marked: seen.added.has(offer("7777").url), refreshed: seen.refreshed, error: seen.error };
}

test("Explore marks a saved role as added and only notes the history failure", async () => {
  const note = "The scan history could not be updated.";
  assert.deepEqual(await addInExplore({ added: 1 }), { count: 1, marked: true, refreshed: 1, error: null });
  assert.deepEqual(await addInExplore({ added: 1, historyError: "disk full" }), { count: 1, marked: true, refreshed: 1, error: note });
  assert.deepEqual(await addInExplore({ added: 0, historyError: "disk full" }), { count: 0, marked: true, refreshed: 0, error: note });
  assert.deepEqual(await addInExplore({ added: 0, error: "locked" }), { count: 0, marked: false, refreshed: 0, error: "locked" });
});
