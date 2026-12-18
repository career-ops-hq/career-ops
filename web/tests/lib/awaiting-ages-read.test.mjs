// readAwaitingAges joins posting facts by the posting URL. A tracker with no
// URL column still has the report's URL, and that one has to find the facts.
//
// Run:  node --experimental-strip-types --test tests/lib/awaiting-ages-read.test.mjs

import "../helpers/web-ts-alias-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
process.env.CAREER_OPS_CODE_ROOT = repo;

const { readAwaitingAges } = await import("../../src/lib/career-ops.ts");
const { mergeLivenessLog } = await import("../../../lib/posting-facts.mjs");
const { ageLabels } = await import("../../src/lib/home/awaiting-age.mjs");

const TODAY = "2026-11-23";
const POSTING = "https://jobs.example.com/role/42";

test("a later uncertain sweep remains visible alongside the last conclusive check", async () => {
  const fixture = useRoot();
  try {
    let log = mergeLivenessLog("", [{ url: POSTING, result: "active", code: "ok" }], "2026-11-20");
    log = mergeLivenessLog(log, [{ url: POSTING, result: "uncertain", code: "blocked" }], "2026-12-06");
    writeFileSync(join(process.env.CAREER_OPS_ROOT, "data", "liveness-checks.tsv"), log);
    const ages = await readAwaitingAges([{ n: "1", url: POSTING }], "2026-12-06");
    assert.equal(ages["1"].open.state, "open");
    assert.equal(ageLabels(ages["1"]).open, "Open, checked 16 days ago; latest check uncertain (blocked), checked today");
    const closed = mergeLivenessLog("", [{ url: POSTING, result: "expired", code: "expired_banner" }], "2026-11-20");
    writeFileSync(join(process.env.CAREER_OPS_ROOT, "data", "liveness-checks.tsv"), mergeLivenessLog(closed, [{ url: POSTING, result: "uncertain", code: "blocked" }], "2026-12-06"));
    const closedAges = await readAwaitingAges([{ n: "1", url: POSTING }], "2026-12-06");
    assert.equal(closedAges["1"].open.state, "closed");
    assert.match(ageLabels(closedAges["1"]).open, /latest check uncertain \(blocked\), checked today/);
  } finally {
    fixture.restore();
  }
});

function useRoot() {
  const root = mkdtempSync(join(tmpdir(), "co-ages-read-"));
  const saved = process.env.CAREER_OPS_ROOT;
  const savedPortals = process.env.CAREER_OPS_PORTALS;
  process.env.CAREER_OPS_ROOT = root;
  delete process.env.CAREER_OPS_PORTALS;
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "data", "liveness-checks.tsv"), `url\tchecked_at\tresult\n${POSTING}\t2026-11-21\texpired\n`);
  return {
    restore() {
      if (saved === undefined) delete process.env.CAREER_OPS_ROOT;
      else process.env.CAREER_OPS_ROOT = saved;
      if (savedPortals === undefined) delete process.env.CAREER_OPS_PORTALS;
      else process.env.CAREER_OPS_PORTALS = savedPortals;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("a tracker URL finds the stored verdict", async () => {
  const fixture = useRoot();
  try {
    const ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].open.state, "closed");
  } finally {
    fixture.restore();
  }
});

test("a row with no tracker URL uses the report-backed URL", async () => {
  const fixture = useRoot();
  try {
    const ages = await readAwaitingAges([{ n: "1", url: "" }], TODAY, () => POSTING);
    assert.equal(ages["1"].open.state, "closed");
    assert.equal(ages["1"].open.checkedDays, 2);
  } finally {
    fixture.restore();
  }
});

test("the tracker URL wins over the fallback", async () => {
  const fixture = useRoot();
  try {
    const ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY, () => "https://jobs.example.com/other");
    assert.equal(ages["1"].open.state, "closed");
  } finally {
    fixture.restore();
  }
});

// The index is cached per version of the two files (a scan history can run to
// hundreds of MB). An edit to either file has to show on the next read.
test("an edited liveness log or scan history is read again", async () => {
  const fixture = useRoot();
  const data = join(process.env.CAREER_OPS_ROOT, "data");
  try {
    writeFileSync(join(data, "scan-history.tsv"), `url\tfirst_seen\n${POSTING}\t2026-11-20\n`);
    let ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].open.state, "closed");
    assert.equal(ages["1"].foundDays, 3);

    writeFileSync(join(data, "liveness-checks.tsv"), `url\tchecked_at\tresult\n${POSTING}\t2026-11-22\tactive\n`);
    ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].open.state, "open");

    writeFileSync(join(data, "scan-history.tsv"), `url\tfirst_seen\n${POSTING}\t2026-11-13\n# edited\n`);
    ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].foundDays, 10);
  } finally {
    fixture.restore();
  }
});

test("portals.yml max_posting_age_days sets the stale threshold; 60 days without it", async () => {
  const fixture = useRoot();
  try {
    const root = process.env.CAREER_OPS_ROOT;
    let ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].staleAfter, 60);
    writeFileSync(join(root, "portals.yml"), "max_posting_age_days: 30\n");
    ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].staleAfter, 30);
  } finally {
    fixture.restore();
  }
});

test("a CAREER_OPS_PORTALS override in the environment does not reach the fixture", async () => {
  const saved = process.env.CAREER_OPS_PORTALS;
  const other = join(tmpdir(), `co-ages-other-${process.pid}.yml`);
  writeFileSync(other, "max_posting_age_days: 90\n");
  process.env.CAREER_OPS_PORTALS = other;
  const fixture = useRoot();
  try {
    const ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].staleAfter, 60);
  } finally {
    fixture.restore();
    assert.equal(process.env.CAREER_OPS_PORTALS, other);
    rmSync(other, { force: true });
    if (saved === undefined) delete process.env.CAREER_OPS_PORTALS;
    else process.env.CAREER_OPS_PORTALS = saved;
  }
});

test("a malformed portals.yml is reported, not replaced by the default", async () => {
  const fixture = useRoot();
  try {
    writeFileSync(join(process.env.CAREER_OPS_ROOT, "portals.yml"), "max_posting_age_days: [\n");
    await assert.rejects(readAwaitingAges([{ n: "1", url: POSTING }], TODAY), { name: "YAMLException" });
  } finally {
    fixture.restore();
  }
});

test("inverse: a comment-only portals.yml is an empty config: the 60-day default, not an error", async () => {
  const fixture = useRoot();
  try {
    writeFileSync(join(process.env.CAREER_OPS_ROOT, "portals.yml"), "# nothing set yet\n");
    const ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].staleAfter, 60);
  } finally {
    fixture.restore();
  }
});
