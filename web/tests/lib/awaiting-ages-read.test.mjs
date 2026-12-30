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

const TODAY = "2026-11-23";
const POSTING = "https://jobs.example.com/role/42";

function useRoot() {
  const root = mkdtempSync(join(tmpdir(), "co-ages-read-"));
  const saved = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "data", "liveness-checks.tsv"), `url\tchecked_at\tresult\n${POSTING}\t2026-11-21\texpired\n`);
  return {
    restore() {
      if (saved === undefined) delete process.env.CAREER_OPS_ROOT;
      else process.env.CAREER_OPS_ROOT = saved;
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

test("an uncertain check in the log reaches the card with its reason (#8824)", async () => {
  const fixture = useRoot();
  try {
    writeFileSync(
      join(process.env.CAREER_OPS_ROOT, "data", "liveness-checks.tsv"),
      `url\tchecked_at\tresult\tcode\n${POSTING}\t2026-11-22\tuncertain\tblocked\n`,
    );
    const ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.deepEqual(ages["1"].open, { state: "uncertain", checkedDays: 1, reason: "blocked" });
  } finally {
    fixture.restore();
  }
});

test("the stale threshold comes from max_posting_age_days in portals.yml, 60 days when unset or broken", async () => {
  const fixture = useRoot();
  const root = process.env.CAREER_OPS_ROOT;
  const savedPortals = process.env.CAREER_OPS_PORTALS;
  delete process.env.CAREER_OPS_PORTALS;
  try {
    // Open, and found 20 days ago: under the default, over a 14-day setting.
    writeFileSync(join(root, "data", "liveness-checks.tsv"), `url\tchecked_at\tresult\n${POSTING}\t2026-11-22\tactive\n`);
    writeFileSync(join(root, "data", "scan-history.tsv"), `url\tfirst_seen\n${POSTING}\t2026-11-03\n`);
    let ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].stale, false, "no portals.yml: the 60-day default");

    writeFileSync(join(root, "portals.yml"), "max_posting_age_days: 14\n");
    ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].stale, true);

    writeFileSync(join(root, "portals.yml"), "title_filter:\n  positive: [engineer]\n");
    ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].stale, false, "key unset: the default");

    writeFileSync(join(root, "portals.yml"), "max_posting_age_days: [14\n  broken: : yaml\n");
    ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].stale, false, "a malformed file does not fail the page");
  } finally {
    if (savedPortals === undefined) delete process.env.CAREER_OPS_PORTALS;
    else process.env.CAREER_OPS_PORTALS = savedPortals;
    fixture.restore();
  }
});

test("max_posting_age_days: 0 turns the stale badge off, as it turns the scan's age filter off", async () => {
  const fixture = useRoot();
  const root = process.env.CAREER_OPS_ROOT;
  const savedPortals = process.env.CAREER_OPS_PORTALS;
  delete process.env.CAREER_OPS_PORTALS;
  try {
    // Open, and found over a year ago: far past the 60-day default.
    writeFileSync(join(root, "data", "liveness-checks.tsv"), `url\tchecked_at\tresult\n${POSTING}\t2026-11-22\tactive\n`);
    writeFileSync(join(root, "data", "scan-history.tsv"), `url\tfirst_seen\n${POSTING}\t2025-11-03\n`);
    writeFileSync(join(root, "portals.yml"), "max_posting_age_days: 0\n");
    const ages = await readAwaitingAges([{ n: "1", url: POSTING }], TODAY);
    assert.equal(ages["1"].foundDays, 385);
    assert.equal(ages["1"].stale, false);
  } finally {
    if (savedPortals === undefined) delete process.env.CAREER_OPS_PORTALS;
    else process.env.CAREER_OPS_PORTALS = savedPortals;
    fixture.restore();
  }
});

// A missing portals.yml is a valid setup; a broken one is not, and the user
// has to be told rather than silently given a different threshold.
test("readStaleThreshold reports a broken portals.yml and stays quiet about a missing one", async () => {
  const { readStaleThreshold } = await import("../../src/lib/career-ops.ts");
  const fixture = useRoot();
  const root = process.env.CAREER_OPS_ROOT;
  const savedPortals = process.env.CAREER_OPS_PORTALS;
  delete process.env.CAREER_OPS_PORTALS;
  try {
    assert.deepEqual(readStaleThreshold(), { days: 60, error: null }, "missing file");

    writeFileSync(join(root, "portals.yml"), "max_posting_age_days: 14\n");
    assert.deepEqual(readStaleThreshold(), { days: 14, error: null });

    writeFileSync(join(root, "portals.yml"), "");
    assert.deepEqual(readStaleThreshold(), { days: 60, error: null }, "an empty file is not broken");
    writeFileSync(join(root, "portals.yml"), "# not set up yet\n\n");
    assert.deepEqual(readStaleThreshold(), { days: 60, error: null }, "a comments-only file is not broken");

    writeFileSync(join(root, "portals.yml"), "max_posting_age_days: [14\n  broken: : yaml\n");
    assert.deepEqual(readStaleThreshold(), { days: 60, error: "portals.yml contains invalid YAML" });

    writeFileSync(join(root, "portals.yml"), "- just\n- a list\n");
    assert.deepEqual(readStaleThreshold(), { days: 60, error: "portals.yml must contain a YAML mapping" });

    // A directory where the file should be: a read failure other than ENOENT.
    rmSync(join(root, "portals.yml"));
    mkdirSync(join(root, "portals.yml"));
    const unreadable = readStaleThreshold();
    assert.equal(unreadable.days, 60);
    assert.match(unreadable.error ?? "", /^could not read portals\.yml/);
  } finally {
    if (savedPortals === undefined) delete process.env.CAREER_OPS_PORTALS;
    else process.env.CAREER_OPS_PORTALS = savedPortals;
    fixture.restore();
  }
});

// Two rows with one number are two postings. A caller that shows both names
// each row, and each then keeps the facts of its own posting.
test("a caller's own key keeps two rows with one number apart", async () => {
  const fixture = useRoot();
  try {
    const rows = [{ n: "12", url: POSTING }, { n: "12", url: "https://jobs.example.com/role/43" }];
    const ages = await readAwaitingAges(rows, TODAY, () => "", 60, (app) => String(rows.indexOf(app)));
    assert.equal(ages["0"].open.state, "closed");
    assert.equal(ages["1"].open.state, "unchecked");
    assert.equal(ages["12"], undefined);
    // Without one, the number is the key, as before.
    const byNumber = await readAwaitingAges([rows[0]], TODAY);
    assert.equal(byNumber["12"].open.state, "closed");
  } finally {
    fixture.restore();
  }
});
