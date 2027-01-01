import "../helpers/web-ts-alias-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("keyword match scores the tailored CV when its HTML exists for the report", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "kw-cv-"));
  const prev = {
    CAREER_OPS_ROOT: process.env.CAREER_OPS_ROOT,
    CAREER_OPS_CODE_ROOT: process.env.CAREER_OPS_CODE_ROOT,
    CAREER_OPS_DATA_DIR: process.env.CAREER_OPS_DATA_DIR,
    CAREER_OPS_PROFILE: process.env.CAREER_OPS_PROFILE,
  };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  delete process.env.CAREER_OPS_DATA_DIR;
  delete process.env.CAREER_OPS_PROFILE;
  try {
    mkdirSync(path.join(root, "reports"), { recursive: true });
    mkdirSync(path.join(root, "output"), { recursive: true });
    mkdirSync(path.join(root, "data"), { recursive: true });
    writeFileSync(path.join(root, "cv.md"), "# Jane Doe\n\nAnalyst at Globex.\n");
    writeFileSync(path.join(root, "data", "applications.md"), "# tracker\n");
    writeFileSync(
      path.join(root, "reports", "001-acme-2026-01-01.md"),
      "## Keywords extracted\n- Zorblax\n\n## Next\n",
    );
    const pdfName = "cv-jane-doe-acme-2026-01-01.pdf";
    writeFileSync(path.join(root, "output", pdfName), "not a real pdf");
    writeFileSync(
      path.join(root, "output", "cv-jane-doe-acme-2026-01-01.html"),
      "<html><body><p>Jane Doe used Zorblax at Globex.</p></body></html>",
    );
    writeFileSync(
      path.join(root, "data", "pdf-index.tsv"),
      ["# report\tpdf\thtml\tformat\tdate", `1\toutput/${pdfName}\toutput/cv-jane-doe-acme-2026-01-01.html\tletter\t2026-01-01`].join("\n"),
    );

    const { GET } = await import("../../src/app/api/keyword-match/route.ts");
    const res = await GET(new Request("http://localhost/api/keyword-match?report=1"));
    const body = await res.json();

    assert.equal(body.available, true, JSON.stringify(body));
    assert.ok(body.result.present.includes("Zorblax"), JSON.stringify(body.result));
    assert.equal(body.result.coveragePct, 100);
    assert.deepEqual(body.result.missing, []);
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

// The card sends the tracker row number, and the CV index is keyed by report
// number. Looked up by row number, a report was scored on the general cv.md, or
// on the CV of the role whose report has that number.
test("keyword match scores the CV of the row's own report, or cv.md when that report has none", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kw-cv-row-"));
  const names = ["CAREER_OPS_ROOT", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_PROFILE"];
  const prev = names.map((name) => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of prev) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  for (const name of names) delete process.env[name];
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;

  for (const dir of ["data", "reports", "output"]) mkdirSync(path.join(root, dir));
  writeFileSync(path.join(root, "cv.md"), "# Jane Doe\n\nReporting in Excel.\n");
  const tracker = [
    "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
    "|---|------|---------|------|-------|--------|-----|--------|-------|",
  ];
  const index = ["# report\tpdf\thtml\tformat\tdate"];
  // Each report asks for the three keywords the CVs have, so the keyword found
  // names the CV that was scored, and for one no CV has, so the missing one names
  // the report. Rows 3 and 4 have the numbers of other rows' reports. Initech has
  // no tailored CV.
  for (const [row, report, company, cvKeyword, reportKeyword] of [
    [1, "003", "Acme", "Figma", "Kubernetes"],
    [3, "004", "Globex", "Tableau", "Terraform"],
    [4, "005", "Initech", null, "Snowflake"],
  ]) {
    const base = `${report}-${company.toLowerCase()}`;
    tracker.push(`| ${row} | 2026-10-01 | ${company} | Analyst | 4.0/5 | Evaluated | | [${report}](../reports/${base}-2026-10-01.md) | |`);
    writeFileSync(path.join(root, "reports", `${base}-2026-10-01.md`), `## Keywords extracted\n- Figma\n- Tableau\n- Excel\n- ${reportKeyword}\n\n## Next\n`);
    if (!cvKeyword) continue;
    const cv = `output/${base}-cv-jane-doe-2026-10-01`;
    writeFileSync(path.join(root, `${cv}.pdf`), "not a real pdf");
    writeFileSync(path.join(root, `${cv}.html`), `<html><body><p>Jane Doe used ${cvKeyword}.</p></body></html>`);
    index.push(`${report}\t${cv}.pdf\t${cv}.html\tletter\t2026-10-01`);
  }
  writeFileSync(path.join(root, "data", "applications.md"), `${tracker.join("\n")}\n`);
  writeFileSync(path.join(root, "data", "pdf-index.tsv"), `${index.join("\n")}\n`);

  const { GET } = await import("../../src/app/api/keyword-match/route.ts");
  const scored = {};
  for (const row of [1, 3, 4]) {
    const res = await GET(new Request(`http://localhost/api/keyword-match?report=${row}`));
    const { present, missing } = (await res.json()).result;
    scored[row] = { present, missing: missing.filter((keyword) => !["Figma", "Tableau", "Excel"].includes(keyword)) };
  }
  assert.deepEqual(scored, {
    1: { present: ["Figma"], missing: ["Kubernetes"] },
    3: { present: ["Tableau"], missing: ["Terraform"] },
    4: { present: ["Excel"], missing: ["Snowflake"] },
  });
});
