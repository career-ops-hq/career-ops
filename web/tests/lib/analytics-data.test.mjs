import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { register } from "node:module";

const WEB_SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const loaderSrc = [
  "import { existsSync } from 'node:fs';",
  "import path from 'node:path';",
  "import { pathToFileURL } from 'node:url';",
  `const WEB_SRC = ${JSON.stringify(WEB_SRC)};`,
  "const EXTS = ['.ts', '.tsx', '.mjs', '.js', '.mts'];",
  "export async function resolve(specifier, context, nextResolve) {",
  "  if (specifier.startsWith('@/')) {",
  "    const base = path.join(WEB_SRC, specifier.slice(2));",
  "    for (const ext of EXTS) { if (existsSync(base + ext)) return { url: pathToFileURL(base + ext).href, shortCircuit: true }; }",
  "    if (existsSync(base)) return { url: pathToFileURL(base).href, shortCircuit: true };",
  "  }",
  "  return nextResolve(specifier, context);",
  "}",
].join("\n");
register("data:text/javascript," + encodeURIComponent(loaderSrc), pathToFileURL(WEB_SRC + "/"));

const { enrichAnalyticsApplication } = await import("../../src/lib/analytics-data.ts");

const application = (notes, role = "AI Engineer") => ({
  n: "1",
  date: "2026-09-18",
  company: "Example",
  role,
  score: "4.0/5",
  status: "Applied",
  pdf: "",
  report: "",
  notes,
});

test("report prose cannot become location or cross-currency compensation", () => {
  const report = `# Example\n\n**Location** | Apply to one team\n\n## Machine Summary\n\n\`\`\`yaml\narchetype_primary: AI Platform / LLMOps\ncomp_estimate_myr_month: MYR 7,000\n\`\`\``;
  const enriched = enrichAnalyticsApplication(application("Kuala Lumpur; Hybrid; MYR 7,000 monthly"), report);

  assert.equal(enriched.archetype, "AI Platform / LLMOps");
  assert.equal(enriched.location, "Kuala Lumpur");
  assert.equal(enriched.workMode, "Hybrid");
  assert.equal(enriched.payMax, 0);
  assert.equal(enriched.paySource, "");
});

test("Search stats evidence comes from notes, not plausible report location/pay/work mode", () => {
  const report = "**Location:** Austin, TX\n**Remote:** On-site\n**Comp:** USD 180K\n**Archetype:** AI Engineer";
  const enriched = enrichAnalyticsApplication(application(""), report);
  assert.equal(enriched.archetype, "AI Engineer");
  assert.equal(enriched.location, "");
  assert.equal(enriched.workMode, "");
  assert.equal(enriched.payMax, 0);
  assert.equal(enriched.paySource, "");
});

test("an archived JD's archetype line is not the report's when it has no Machine Summary", () => {
  const report = "**Archetype:** AI Engineer\n\n## Job Description (archived verbatim)\n\n```text\narchetype: Planted\n```\n";
  assert.equal(enrichAnalyticsApplication(application(""), report).archetype, "AI Engineer");
});

test("tracker note conventions provide location, work mode and pay", () => {
  const enriched = enrichAnalyticsApplication(
    application("Berlin; Remote; Salary $140-180K (POSTED)"),
    "**Archetype:** Applied AI Engineer",
  );

  assert.equal(enriched.archetype, "Applied AI Engineer");
  assert.equal(enriched.location, "Berlin");
  assert.equal(enriched.workMode, "Remote");
  assert.equal(enriched.payMax, 180_000);
  assert.equal(enriched.paySource, "POSTED");
});

test("funding figures are not treated as compensation", () => {
  const enriched = enrichAnalyticsApplication(application("Remote; $70M Series C"));

  assert.equal(enriched.workMode, "Remote");
  assert.equal(enriched.payMax, 0);
});

test("uppercase prose and currency-less monthly shorthand stay out of analytics", () => {
  const enriched = enrichAnalyticsApplication(
    application("BEST TECHNICAL FIT IN THE PIPELINE. Salary 7K monthly."),
  );

  assert.equal(enriched.location, "");
  assert.equal(enriched.payMax, 0);
});

test("non-USD amounts and finance acronyms are not relabeled as USD or locations", () => {
  const enriched = enrichAnalyticsApplication(
    application("GL, AP, AR and trial balance. Singapore salary SGD 7K monthly."),
  );

  assert.equal(enriched.location, "Singapore");
  assert.equal(enriched.payMax, 0);
});

test("role text does not leak into a city and state parsed from notes", () => {
  const enriched = enrichAnalyticsApplication(
    application("Austin, TX; Hybrid", "Platform Engineer"),
  );

  assert.equal(enriched.location, "Austin");
  assert.equal(enriched.workMode, "Hybrid");
});

test("a location without a work-mode signal stays unclassified", () => {
  const enriched = enrichAnalyticsApplication(application("Berlin; Salary USD 140K (posted)"));

  assert.equal(enriched.location, "Berlin");
  assert.equal(enriched.workMode, "");
  assert.equal(enriched.payMax, 140_000);
});

test("an unlabelled or estimated note figure is no pay value", () => {
  assert.equal(enrichAnalyticsApplication(application("Berlin; Salary USD 140K")).payMax, 0);
  const est = enrichAnalyticsApplication(application("Remote; est. $150-190K market"));
  assert.equal(est.payMax, 0);
  assert.equal(est.paySource, "");
});

test("a dollar amount explicitly qualified as CAD is not treated as USD", () => {
  const enriched = enrichAnalyticsApplication(application("Remote; Salary $140K CAD"));

  assert.equal(enriched.workMode, "Remote");
  assert.equal(enriched.payMax, 0);
  assert.equal(enriched.paySource, "");
});

test("trailing USD qualifies compensation without accepting other currencies", () => {
  for (const [notes, expected] of [
    ["Salary: 140K USD (posted)", 140_000],
    ["Salary: 140K USD", 0],
    ["Salary: 140-180K USD (POSTED)", 180_000],
    ["Salary: 140K CAD", 0],
    ["Salary: CAD $140K", 0],
    ["Salary: 140K", 0],
  ]) {
    assert.equal(enrichAnalyticsApplication(application(notes)).payMax, expected, notes);
  }
});

test("a negated remote in the notes is not charted as Remote", () => {
  const mode = (notes, role) => enrichAnalyticsApplication(application(notes, role)).workMode;
  for (const notes of ["On-site only, no remote", "Austin, TX; not remote", "Non-remote role in NYC", "Remote not available; onsite Berlin"]) {
    assert.equal(mode(notes), "Full", notes);
  }
  assert.equal(mode("Hybrid, no remote Fridays"), "Hybrid");
  assert.equal(mode("Fully remote (US)"), "Remote");
  assert.equal(mode("Remote; nonprofit"), "Remote");
  assert.equal(mode("", "Nonprofit Program Manager - Remote"), "Remote", "the negation never crosses a letter");
  assert.equal(mode("On-site; no. Remote ok"), "Remote", "a period ends the negation");
  assert.equal(mode("remote work is not available"), "Full");
  assert.equal(mode("Remote\nwork is not available"), "Remote", "a line break ends the negation");
});

test("an estimate in its own clause does not exclude the posted range beside it", () => {
  const enriched = enrichAnalyticsApplication(application("Salary $140-180K (POSTED); est. $100K"));
  assert.equal(enriched.payMax, 180_000);
  assert.equal(enriched.paySource, "POSTED");
});

test("a negated posted marker is no posted pay", () => {
  for (const note of ["Salary $140-180K (not posted); est. $100K", "Salary $140-180K unposted"]) {
    const enriched = enrichAnalyticsApplication(application(note));
    assert.notEqual(enriched.paySource, "POSTED", note);
  }
});
