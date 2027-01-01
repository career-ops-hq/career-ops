import "../helpers/web-ts-alias-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
process.env.CAREER_OPS_CODE_ROOT = repo;

const { readCommuteIndex } = await import("../../src/lib/career-ops.ts");
const { commuteFor } = await import("../../src/lib/pipeline-commute.mjs");

function useRoot() {
  const root = mkdtempSync(join(tmpdir(), "co-commute-read-"));
  mkdirSync(join(root, "data"));
  const saved = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  return {
    root,
    restore() {
      if (saved === undefined) delete process.env.CAREER_OPS_ROOT;
      else process.env.CAREER_OPS_ROOT = saved;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("no data/commute.tsv means no commute plugin", () => {
  const fixture = useRoot();
  try {
    assert.equal(readCommuteIndex(), null);
  } finally {
    fixture.restore();
  }
});

test("the plugin's file is read from the data root", () => {
  const fixture = useRoot();
  try {
    writeFileSync(
      join(fixture.root, "data", "commute.tsv"),
      "url\tlocation\tprecision\tlat\tlon\tkm\tmin\tchecked\tfactor\nhttps://jobs.example.com/a\tBerlin\taddress\t52.5\t13.4\t20\t25\t2026-11-30\t1\n",
    );
    const index = readCommuteIndex();
    assert.ok(index);
    assert.equal(index.error, null);
    assert.equal(commuteFor(index, "https://jobs.example.com/a"), 25);
  } finally {
    fixture.restore();
  }
});

test("a commute file that cannot be read is reported, not taken for a missing one", () => {
  const fixture = useRoot();
  try {
    mkdirSync(join(fixture.root, "data", "commute.tsv"));
    assert.throws(() => readCommuteIndex(), (err) => err && err.code !== "ENOENT");
  } finally {
    fixture.restore();
  }
});
