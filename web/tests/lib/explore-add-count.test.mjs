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
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
