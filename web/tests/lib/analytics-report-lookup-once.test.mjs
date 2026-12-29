import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import "../helpers/web-ts-alias-loader.mjs";

const skipTs = !process.features?.typescript && "this Node cannot import career-ops.ts (no type stripping)";
const careerOps = skipTs ? {} : await import("@/lib/career-ops");
const analytics = skipTs ? {} : await import("@/lib/analytics-data");

const ROWS = 40;
const report = (archetype) => `# Evaluation\n\n## Machine Summary\n\n\`\`\`yaml\narchetype_primary: ${archetype}\n\`\`\`\n`;

function seed(root) {
  mkdirSync(join(root, "data"), { recursive: true });
  mkdirSync(join(root, "reports"), { recursive: true });
  const rows = [];
  for (let n = 1; n <= ROWS; n++) {
    const file = `${String(n).padStart(3, "0")}-northwind-labs-2026-10-01.md`;
    writeFileSync(join(root, "reports", file), report(`Archetype ${n}`));
    const link = n % 2 ? `[${n}](../reports/${file})` : "—";
    rows.push(`| ${n} | 2026-10-01 | Northwind Labs | Engineer ${n} | 4.0/5 | Applied | ❌ | ${link} | remote |`);
  }
  writeFileSync(join(root, "reports", "002-RESERVED.md"), "");
  writeFileSync(join(root, "data", "applications.md"), [
    "# Applications Tracker", "",
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|---|---|---|---|---|---|---|---|",
    ...rows, "",
  ].join("\n"));
}

test("Search stats reads the tracker and lists reports/ once for the whole page", { skip: skipTs }, () => {
  const root = mkdtempSync(join(tmpdir(), "co-analytics-lookup-once-"));
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const { readFileSync, readdirSync, statSync } = fs;
  const reads = [];
  const listings = [];
  const stats = [];
  try {
    seed(root);
    process.env.CAREER_OPS_ROOT = root;
    fs.readFileSync = function (p, ...rest) {
      reads.push(String(p));
      return readFileSync.call(this, p, ...rest);
    };
    fs.readdirSync = function (p, ...rest) {
      listings.push(String(p));
      return readdirSync.call(this, p, ...rest);
    };
    fs.statSync = function (p, ...rest) {
      stats.push(String(p));
      return statSync.call(this, p, ...rest);
    };

    const rows = analytics.analyticsApplications(careerOps.readApplications());

    assert.deepEqual(
      rows.map((r) => r.archetype),
      Array.from({ length: ROWS }, (_, i) => `Archetype ${i + 1}`),
      "every row, linked or found by number, gets its own report's archetype",
    );
    assert.equal(reads.filter((p) => p.endsWith("applications.md")).length, 1, "the tracker was read more than once");
    // One readApplications stats the tracker before the read and again after it.
    // A second call hits the cache and still stats the file, so two is the ceiling.
    assert.equal(stats.filter((p) => p.endsWith("applications.md")).length, 2, "the tracker was stat'd by more than one read");
    assert.ok(listings.filter((p) => p.endsWith("reports")).length <= 1, "reports/ was listed more than once");
  } finally {
    fs.readFileSync = readFileSync;
    fs.readdirSync = readdirSync;
    fs.statSync = statSync;
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

test("two rows that share a number keep the report each one links", { skip: skipTs }, () => {
  const root = mkdtempSync(join(tmpdir(), "co-analytics-shared-number-"));
  const prevRoot = process.env.CAREER_OPS_ROOT;
  try {
    mkdirSync(join(root, "data"), { recursive: true });
    mkdirSync(join(root, "reports"), { recursive: true });
    writeFileSync(join(root, "reports", "011-larkspur.md"), report("Larkspur"));
    writeFileSync(join(root, "reports", "011-quillfeather.md"), report("Quillfeather"));
    writeFileSync(join(root, "data", "applications.md"), [
      "# Applications Tracker", "",
      "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
      "|---|---|---|---|---|---|---|---|---|",
      "| 11 | 2026-10-01 | Larkspur Analytics | Engineer | 4.0/5 | Applied | ❌ | [11](../reports/011-larkspur.md) | remote |",
      "| 11 | 2026-10-02 | Quillfeather Health | Designer | 4.0/5 | Applied | ❌ | [11](../reports/011-quillfeather.md) | remote |",
      "",
    ].join("\n"));
    process.env.CAREER_OPS_ROOT = root;
    const rows = analytics.analyticsApplications(careerOps.readApplications());
    assert.deepEqual(rows.map((row) => row.archetype), ["Larkspur", "Quillfeather"]);
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

function row(n, company, reportCell, notes = "") {
  return `| ${n} | 2026-10-02 | ${company} | Engineer | 4.0/5 | Evaluated | ❌ | ${reportCell} | ${notes} |`;
}

function withTracker(prefix, lines, files, fn) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const prevRoot = process.env.CAREER_OPS_ROOT;
  try {
    mkdirSync(join(root, "data"), { recursive: true });
    mkdirSync(join(root, "reports"), { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(root, "reports", name), text);
    }
    writeFileSync(join(root, "data", "applications.md"), [
      "# Applications Tracker", "",
      "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
      "|---|---|---|---|---|---|---|---|---|",
      ...lines, "",
    ].join("\n"));
    process.env.CAREER_OPS_ROOT = root;
    return fn();
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
  }
}

function appBy(apps, n) {
  const app = apps.find((item) => item.n === String(n));
  assert.ok(app, `tracker row ${n} was not read`);
  return app;
}

test("a link-less row does not open the report another row links", { skip: skipTs }, () => {
  withTracker("co-report-linkless-", [
    row(3, "Acme", "—"),
    row(5, "Globex", "[3](../reports/003-globex-2026-10-02.md)"),
  ], {
    "003-globex-2026-10-02.md": report("Globex"),
  }, () => {
    const { statSync } = fs;
    const stats = [];
    fs.statSync = function (p, ...rest) {
      stats.push(String(p));
      return statSync.call(this, p, ...rest);
    };
    try {
      assert.equal(careerOps.findReportFile("3"), null);
      assert.equal(stats.filter((p) => p.endsWith("applications.md")).length, 2, "findReportFile read the tracker more than once");
      assert.equal(basename(careerOps.findReportFile("5")), "003-globex-2026-10-02.md");

      const apps = careerOps.readApplications();
      const tracked = stats.filter((p) => p.endsWith("applications.md")).length;
      const read = careerOps.requestReportReader(apps);
      assert.equal(read(appBy(apps, 3)), null);
      assert.equal(read(appBy(apps, 5)).file, "003-globex-2026-10-02.md");
      assert.equal(stats.filter((p) => p.endsWith("applications.md")).length, tracked, "requestReportReader stat'd the tracker");
    } finally {
      fs.statSync = statSync;
    }
  });
});

test("a dead report link does not fall back onto another row's report", { skip: skipTs }, () => {
  withTracker("co-report-dead-", [
    row(3, "Acme", "[3](../reports/003-acme.md)"),
    row(5, "Globex", "[3](../reports/003-globex-2026-10-02.md)"),
  ], {
    "003-globex-2026-10-02.md": report("Globex"),
  }, () => {
    assert.equal(careerOps.findReportFile("3"), null);
    assert.equal(basename(careerOps.findReportFile("5")), "003-globex-2026-10-02.md");
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 3)), null);
    assert.equal(read(appBy(apps, 5)).file, "003-globex-2026-10-02.md");
  });
});

test("a link-less row keeps the filename fallback when no other row references it", { skip: skipTs }, () => {
  withTracker("co-report-legacy-", [
    row(3, "Acme", "—"),
  ], {
    "003-acme.md": report("Acme"),
  }, () => {
    assert.equal(basename(careerOps.findReportFile("3")), "003-acme.md");
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 3)).file, "003-acme.md");
    assert.match(read(appBy(apps, 3)).content, /archetype_primary: Acme/);
  });
});

test("a dead link keeps the filename fallback when it is the only reference", { skip: skipTs }, () => {
  withTracker("co-report-dead-only-", [
    row(3, "Acme", "[3](../reports/003-missing.md)"),
  ], {
    "003-acme.md": report("Acme"),
  }, () => {
    assert.equal(basename(careerOps.findReportFile("3")), "003-acme.md");
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 3)).file, "003-acme.md");
  });
});

test("a Notes mention beside a Report link blocks another row's filename fallback", { skip: skipTs }, () => {
  withTracker("co-report-notes-beside-link-", [
    row(1, "Acme", "[8](../reports/008-acme-2026-10-01.md)", "[see](../reports/003-globex-2026-10-02.md)"),
    row(3, "Globex", "", ""),
  ], {
    "008-acme-2026-10-01.md": report("Acme"),
    "003-globex-2026-10-02.md": report("Globex"),
  }, () => {
    assert.equal(careerOps.findReportFile("3"), null);
    assert.equal(basename(careerOps.findReportFile("1")), "008-acme-2026-10-01.md");
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 3)), null);
    assert.equal(read(appBy(apps, 1)).file, "008-acme-2026-10-01.md");
  });
});

test("a notes-only reference blocks another row's filename fallback", { skip: skipTs }, () => {
  withTracker("co-report-notes-", [
    row(3, "Acme", "—"),
    row(5, "Globex", "—", "[see](../reports/003-globex-2026-10-02.md)"),
  ], {
    "003-globex-2026-10-02.md": report("Globex"),
  }, () => {
    assert.equal(careerOps.findReportFile("3"), null);
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 3)), null);
    assert.equal(appBy(apps, 5).notes, "[see](../reports/003-globex-2026-10-02.md)");
  });
});

test("a label that disagrees with the filename still claims both numbers", { skip: skipTs }, () => {
  withTracker("co-report-mismatch-", [
    row(3, "Acme", "—"),
    row(5, "Globex", "[5](../reports/003-globex-2026-10-02.md)"),
  ], {
    "003-globex-2026-10-02.md": report("Globex"),
  }, () => {
    assert.equal(careerOps.findReportFile("3"), null);
    assert.equal(basename(careerOps.findReportFile("5")), "003-globex-2026-10-02.md");
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 3)), null);
    assert.equal(read(appBy(apps, 5)).file, "003-globex-2026-10-02.md");
  });
});

test("a missing tracker row does not resolve a report another row references", { skip: skipTs }, () => {
  withTracker("co-report-absent-", [
    row(5, "Globex", "[3](../reports/003-globex-2026-10-02.md)"),
  ], {
    "003-globex-2026-10-02.md": report("Globex"),
  }, () => {
    assert.equal(careerOps.findReportFile("3"), null);
    assert.equal(basename(careerOps.findReportFile("5")), "003-globex-2026-10-02.md");
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read({ n: "3", report: "—", notes: "" }), null);
    assert.equal(read(appBy(apps, 5)).file, "003-globex-2026-10-02.md");
  });
});

test("a live report link wins when another row references the same number", { skip: skipTs }, () => {
  withTracker("co-report-live-", [
    row(3, "Acme", "[7](../reports/007-acme-2026-10-01.md)"),
    row(7, "Globex", "[3](../reports/003-globex-2026-10-01.md)"),
  ], {
    "007-acme-2026-10-01.md": report("Acme"),
    "003-globex-2026-10-01.md": report("Globex"),
  }, () => {
    assert.equal(basename(careerOps.findReportFile("3")), "007-acme-2026-10-01.md");
    assert.equal(basename(careerOps.findReportFile("7")), "003-globex-2026-10-01.md");
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 3)).file, "007-acme-2026-10-01.md");
    assert.equal(read(appBy(apps, 7)).file, "003-globex-2026-10-01.md");
  });
});

test("a RESERVED sentinel is never the filename fallback", { skip: skipTs }, () => {
  withTracker("co-report-reserved-", [
    row(2, "Acme", "—"),
  ], {
    "002-RESERVED.md": "",
    "002-acme.md": report("Acme"),
  }, () => {
    assert.equal(basename(careerOps.findReportFile("2")), "002-acme.md");
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 2)).file, "002-acme.md");
  });
  withTracker("co-report-reserved-only-", [
    row(2, "Acme", "—"),
  ], {
    "002-RESERVED.md": "",
  }, () => {
    assert.equal(careerOps.findReportFile("2"), null);
    const apps = careerOps.readApplications();
    const read = careerOps.requestReportReader(apps);
    assert.equal(read(appBy(apps, 2)), null);
  });
});

test("a reports path that is not a directory is an error, not missing data", { skip: skipTs }, () => {
  const root = mkdtempSync(join(tmpdir(), "co-analytics-reports-not-dir-"));
  const prevRoot = process.env.CAREER_OPS_ROOT;
  try {
    mkdirSync(join(root, "data"), { recursive: true });
    writeFileSync(join(root, "reports"), "not a directory\n");
    writeFileSync(join(root, "data", "applications.md"), [
      "# Applications Tracker", "",
      "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
      "|---|---|---|---|---|---|---|---|---|",
      "| 11 | 2026-10-01 | Larkspur Analytics | Engineer | 4.0/5 | Applied | ❌ | - | remote |",
      "",
    ].join("\n"));
    process.env.CAREER_OPS_ROOT = root;
    assert.throws(
      () => analytics.analyticsApplications(careerOps.readApplications()),
      (err) => err && err.code === "ENOTDIR",
    );
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
  }
});
