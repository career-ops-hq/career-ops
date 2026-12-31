/**
 * An application started from a pasted link has no tracker number, so its CV is
 * looked up by company name. When the company has CVs for different roles, the
 * newest may be written for another one, so the apply flow attaches none and
 * says why (#10034).
 *
 * Run (from web/):  node --test tests/lib/cv-roles.test.mjs
 */
import "../helpers/web-ts-alias-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { resolveSessionCv } = await import("../../src/lib/apply/cv.ts");
const { CV_ROLES_ISSUE } = await import("../../src/lib/apply/cv-roles.mjs");
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const REPO = join(SRC, "..", "..");

/**
 * Resolve against a throwaway root. `files` go oldest first. `tracked` lists
 * Acme's reports, `others` lists [report, company] for the rest of the tracker.
 */
async function resolve({ files, index = [], indexAt = "data/pdf-index.tsv", tracked = [], others = [], ...opts }) {
  const root = mkdtempSync(join(tmpdir(), "cv-roles-"));
  mkdirSync(join(root, "output"));
  mkdirSync(join(root, "data"));
  files.forEach((name, i) => {
    const file = join(root, "output", name);
    writeFileSync(file, "stub");
    const at = new Date(Date.now() - (files.length - i) * 3_600_000);
    utimesSync(file, at, at);
  });
  if (index.length) {
    writeFileSync(join(root, indexAt),
      index.map(([report, name]) => [report, `output/${name}`, "", "letter", "2026-12-01", "cv"].join("\t")).join("\n") + "\n");
  }
  if (indexAt === "unreadable") mkdirSync(join(root, "data", "pdf-index.tsv"));
  const rows = [...tracked.map((report) => [report, "Acme"]), ...others];
  if (rows.length) {
    writeFileSync(join(root, "data", "applications.md"), [
      "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |",
      "|---|---|---|---|---|---|---|---|---|",
      ...rows.map(([report, company], i) => `| ${i + 1} | 2026-12-01 | ${company} | Role ${i + 1} | 4.5/5 | Evaluated | | [${report}](../reports/${report}-acme-2026-12-01.md) | |`),
    ].join("\n") + "\n");
  }
  const saved = { root: process.env.CAREER_OPS_ROOT, code: process.env.CAREER_OPS_CODE_ROOT, index: process.env.CAREER_OPS_PDF_INDEX };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = indexAt === "unresolved" ? root : REPO;
  if (indexAt === "custom.tsv") process.env.CAREER_OPS_PDF_INDEX = join(root, indexAt);
  else delete process.env.CAREER_OPS_PDF_INDEX;
  let warnings = 0;
  try {
    const cv = await resolveSessionCv({ ...opts, onAmbiguous: () => { warnings += 1; } });
    return { cv: cv && cv.slice(join(root, "output").length + 1), warnings };
  } finally {
    for (const [key, value] of [["CAREER_OPS_ROOT", saved.root], ["CAREER_OPS_CODE_ROOT", saved.code], ["CAREER_OPS_PDF_INDEX", saved.index]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

const ROLE_A = "018-acme-cv-dana-quinn-2026-12-01.pdf";
const ROLE_B = "019-acme-cv-dana-quinn-2026-12-02.pdf";

test("a pasted link attaches none of a company's CVs for different roles, and warns once", async () => {
  assert.deepEqual(await resolve({ files: [ROLE_A, ROLE_B], company: "Acme" }), { cv: null, warnings: 1 });
});

test("the same holds when only the form title names the company", async () => {
  assert.deepEqual(await resolve({ files: [ROLE_A, ROLE_B], title: "Director - US @ Acme" }), { cv: null, warnings: 1 });
});

test("a refused company is not looked up again under the form title", async () => {
  const files = [ROLE_A, ROLE_B, "020-other-cv-dana-quinn-2026-12-03.pdf"];
  assert.deepEqual(await resolve({ files, company: "Acme", title: "Director - US @ Other" }), { cv: null, warnings: 1 });
});

test("one CV for the company is attached", async () => {
  assert.deepEqual(await resolve({ files: [ROLE_A], company: "Acme" }), { cv: ROLE_A, warnings: 0 });
});

test("one role rendered twice attaches the newest", async () => {
  const again = "018-acme-cv-dana-quinn-2026-12-05.pdf";
  assert.deepEqual(await resolve({ files: [ROLE_A, again], company: "Acme" }), { cv: again, warnings: 0 });
  // The older layout has no report number, only a date that differs.
  const older = ["cv-dana-quinn-acme-2026-11-01.pdf", "cv-dana-quinn-acme-2026-11-09.pdf"];
  assert.deepEqual(await resolve({ files: older, company: "Acme" }), { cv: older[1], warnings: 0 });
});

test("the manifest's report decides for a name that carries none", async () => {
  const files = ["cv-dana-quinn-acme-2026-11-01.pdf", "cv-dana-quinn-acme-2026-11-09.pdf"];
  const index = [["18", files[0]], ["19", files[1]]];
  assert.deepEqual(await resolve({ files, index, company: "Acme" }), { cv: null, warnings: 1 });
  assert.deepEqual(await resolve({ files: [files[0], ROLE_A], index: [["018", files[0]]], company: "Acme" }), { cv: ROLE_A, warnings: 0 });
});

test("a CV with no report counts as the company's one tracked role, and as any of several", async () => {
  const files = ["cv-dana-quinn-acme-2026-11-01.pdf", ROLE_A];
  assert.deepEqual(await resolve({ files, tracked: ["018"], company: "Acme" }), { cv: ROLE_A, warnings: 0 });
  assert.deepEqual(await resolve({ files, tracked: ["018", "019"], company: "Acme" }), { cv: null, warnings: 1 });
  // Nothing tracked for the company: nothing says these are one role.
  assert.deepEqual(await resolve({ files, company: "Acme" }), { cv: null, warnings: 1 });
});

test("same-named CVs are refused once the company has a second tracked role", async () => {
  const files = ["cv-dana-quinn-acme-2026-11-01.pdf", "cv-dana-quinn-acme-2026-11-09.pdf"];
  assert.deepEqual(await resolve({ files, tracked: ["018"], company: "Acme" }), { cv: files[1], warnings: 0 });
  assert.deepEqual(await resolve({ files, tracked: ["018", "019"], company: "Acme" }), { cv: null, warnings: 1 });
});

test("an older name's words after the company tell its roles apart", async () => {
  const roles = ["cv-dana-quinn-acme-engineer-2026-11-01.pdf", "cv-dana-quinn-acme-manager-2026-11-09.pdf"];
  assert.deepEqual(await resolve({ files: roles, tracked: ["018"], company: "Acme" }), { cv: null, warnings: 1 });
  // Versions and another spelling of the candidate are not roles.
  const versions = ["cv-dana-quinn-acme-2026-11-01.pdf", "cv-dana-quinn-acme-2026-11-01.v2.pdf", "cv-danaquinn-acme-2026-11-01-v3.pdf"];
  assert.deepEqual(await resolve({ files: versions, tracked: ["018"], company: "Acme" }), { cv: versions[2], warnings: 0 });
});

test("a CV made for a report that is not the company's own is not attached", async () => {
  const bank = "cv-dana-quinn-acme-bank-2026-11-01.pdf";
  assert.deepEqual(await resolve({ files: [bank], index: [["44", bank]], tracked: ["018"], company: "Acme" }), { cv: null, warnings: 1 });
});

test("one CV is refused once the company has a second tracked role, whoever's it is", async () => {
  const files = ["cv-dana-quinn-acme-2026-11-01.pdf"];
  assert.deepEqual(await resolve({ files, tracked: ["018"], company: "Acme" }), { cv: files[0], warnings: 0 });
  assert.deepEqual(await resolve({ files, tracked: ["018", "019"], company: "Acme" }), { cv: null, warnings: 1 });
  // The CV is report 018's, and the link may be for 019.
  assert.deepEqual(await resolve({ files: [ROLE_A], tracked: ["018", "019"], company: "Acme" }), { cv: null, warnings: 1 });
  assert.deepEqual(await resolve({ files: [ROLE_A], tracked: ["018"], company: "Acme" }), { cv: ROLE_A, warnings: 0 });
});

test("another company's report is refused when this company has none, and an unowned one is not", async () => {
  const bank = "cv-dana-quinn-acme-bank-2026-11-01.pdf";
  const index = [["44", bank]];
  assert.deepEqual(await resolve({ files: [bank], index, others: [["044", "Acme Bank"]], company: "Acme" }), { cv: null, warnings: 1 });
  assert.deepEqual(await resolve({ files: [ROLE_A], others: [["044", "Acme Bank"]], company: "Acme" }), { cv: ROLE_A, warnings: 0 });
});

test("the role is read from the manifest the core uses, and an unreadable one attaches nothing", async () => {
  const files = ["cv-dana-quinn-acme-2026-11-01.pdf", "cv-dana-quinn-acme-2026-11-09.pdf"];
  const index = [["18", files[0]], ["19", files[1]]];
  assert.deepEqual(await resolve({ files, index, indexAt: "custom.tsv", company: "Acme" }), { cv: null, warnings: 1 });
  assert.deepEqual(await resolve({ files, indexAt: "unreadable", company: "Acme" }), { cv: null, warnings: 1 });
  // A checkout whose core cannot say where the manifest is.
  assert.deepEqual(await resolve({ files, indexAt: "unresolved", company: "Acme" }), { cv: null, warnings: 1 });
});

test("an older name that ends with the company again keeps its role", async () => {
  const files = ["cv-dana-quinn-acme-engineer-acme-2026-11-01.pdf", "cv-dana-quinn-acme-designer-acme-2026-11-09.pdf"];
  assert.deepEqual(await resolve({ files, company: "Acme" }), { cv: null, warnings: 1 });
});

test("a hidden employer matches no CV, whether it is named by the caller or the title", async () => {
  const files = ["cv-dana-quinn-confidential-2026-11-01.pdf"];
  for (const company of ["Confidential", "CONFIDENTIAL - Series B Healthcare", "Confidential \u2014 Series B Healthcare"]) {
    assert.deepEqual(await resolve({ files, company }), { cv: null, warnings: 0 }, company);
  }
  assert.deepEqual(await resolve({ files, title: "Director - US @ Confidential" }), { cv: null, warnings: 0 });
});

test("an application number still never falls back to the company", async () => {
  assert.deepEqual(await resolve({ files: [ROLE_A], company: "Acme", application: "999" }), { cv: null, warnings: 0 });
});

test("every route that reports on the attachment passes the warning on", () => {
  assert.equal(CV_ROLES_ISSUE.level, "warn");
  // The drive also ends early: before the form, and when it cannot be read back.
  const drive = readFileSync(join(SRC, "app", "api", "apply", "drive", "route.ts"), "utf8");
  assert.equal(drive.match(/\? \[CV_ROLES_ISSUE\] : \[\]/g).length, 3);
  for (const route of ["fill", "drive", "session"]) {
    const source = readFileSync(join(SRC, "app", "api", "apply", route, "route.ts"), "utf8");
    assert.match(source, /resolveSessionCv\(\{[^\n]*onAmbiguous:/, route);
    assert.match(source, /(\? \[CV_ROLES_ISSUE\] : \[\]|issues\.push\(CV_ROLES_ISSUE\))/, route);
  }
});
