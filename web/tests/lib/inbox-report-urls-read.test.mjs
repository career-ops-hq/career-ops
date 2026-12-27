import "../helpers/web-ts-alias-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const { readInbox } = await import("../../src/lib/career-ops.ts");

test("readInbox reads the URLs of each tracked row's linked report", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const root = mkdtempSync(join(tmpdir(), "co-inbox-report-"));
  const saved = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  try {
    mkdirSync(join(root, "data"));
    mkdirSync(join(root, "reports"));
    // Report links resolve from the tracker's folder.
    writeFileSync(join(root, "data", "applications.md"), "# Applications Tracker\n");
    mkdirSync(join(root, "reports", "002-broken.md"));
    writeFileSync(join(root, "data", "pipeline.md"), "- [ ] https://careers.acme.example/jobs/1 | Acme | Engineer\n- [ ] https://careers.acme.example/jobs/2 | Acme | Engineer\n");
    const report = join(root, "reports", "001-acme.md");
    const rows = [
      { url: "https://board.example.test/view/1", report: "[001](../reports/001-acme.md)" },
      { url: "", report: "[002](../reports/002-broken.md)" },
    ];
    const pending = () => readInbox(rows).filter((j) => !j.done).map((j) => j.url.slice(-1));

    assert.deepEqual(pending(), ["1", "2"], "a missing report hides nothing");
    assert.equal(warn.mock.callCount(), 1, "an unreadable report warns once, a missing one not at all");
    assert.match(warn.mock.calls[0].arguments[0], /002-broken\.md could not be read/);
    writeFileSync(report, "**URL:** https://careers.acme.example/jobs/1\n");
    assert.deepEqual(pending(), ["2"]);
    writeFileSync(report, "**URL:** https://careers.acme.example/jobs/200\n");
    assert.deepEqual(pending(), ["1", "2"], "an edited report is read again");
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test("readInbox never opens a linked report that resolves outside the project", (t) => {
  t.mock.method(console, "warn", () => {});
  const root = mkdtempSync(join(tmpdir(), "co-inbox-report-"));
  const outside = mkdtempSync(join(tmpdir(), "co-inbox-outside-"));
  const saved = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  try {
    mkdirSync(join(root, "data"));
    mkdirSync(join(root, "reports"));
    writeFileSync(join(root, "data", "applications.md"), "# Applications Tracker\n");
    writeFileSync(join(root, "data", "pipeline.md"), "- [ ] https://careers.acme.example/jobs/1 | Acme | Engineer\n- [ ] https://careers.acme.example/jobs/2 | Acme | Engineer\n");
    const stray = join(outside, "003-elsewhere.md");
    writeFileSync(stray, "**URL:** https://careers.acme.example/jobs/2\n");
    writeFileSync(join(root, "reports", "001-acme.md"), "**URL:** https://careers.acme.example/jobs/1\n");
    const rows = [
      { url: "", report: `[003](${relative(join(root, "data"), stray).split("\\").join("/")})` },
      { url: "", report: "[001](../reports/001-acme.md)" },
    ];
    const read = t.mock.method(fs, "readFileSync");
    const pending = readInbox(rows).filter((j) => !j.done).map((j) => j.url.slice(-1));
    assert.deepEqual(pending, ["2"], "a contained report still hides its posting; the outside one hides nothing");
    const opened = read.mock.calls.map((c) => String(c.arguments[0]));
    assert.ok(!opened.some((f) => f.includes("003-elsewhere")), `the outside report was read: ${opened.join(", ")}`);
    assert.ok(opened.some((f) => f.includes("001-acme")), "the contained report is read");
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = saved;
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
