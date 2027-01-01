// roleFamily drops a trailing "City, ST" location like the other location
// parts, so the same role in two cities lands in one Salary-view group.
//
// Run:  node --test web/tests/lib/comp-role-family-city-state.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { roleFamily, salaryView, profileComp } from "../../src/lib/comp.mjs";

test("roleFamily drops a trailing City, ST location after a dash or a comma", () => {
  assert.equal(roleFamily("Software Engineer - Austin, TX"), "software engineer");
  assert.equal(roleFamily("Software Engineer, Boston, MA"), "software engineer");
  assert.equal(roleFamily("Senior Data Analyst - New York, NY"), "data analyst");
  assert.equal(roleFamily("Data Analyst, Salt Lake City, UT"), "data analyst");
  assert.equal(roleFamily("Product Manager, Washington, DC"), "product manager");
  assert.equal(roleFamily("Software Engineer - Austin, TX, United States"), "software engineer");
});

test("roleFamily keeps the Remote/country location handling as it was", () => {
  assert.equal(roleFamily("AML Analyst with Mandarin - Remote, Kuala Lumpur"), "aml analyst with mandarin");
  assert.equal(roleFamily("Compliance Officer, Zimbabwe"), "compliance officer zimbabwe");
  assert.equal(roleFamily("Lead AML Analyst (Remote)"), "aml analyst");
});

test("roleFamily does not take an acronym for a city", () => {
  assert.equal(roleFamily("Data Analyst, SQL, BI"), "data analyst sql");
  assert.equal(roleFamily("AI Engineer, ML Platform"), "ai engineer ml platform");
});

test("roleFamily keeps distinct two-letter specialties like UX, HR and QA", () => {
  assert.equal(roleFamily("Engineer, Search, UX"), "engineer search");
  assert.equal(roleFamily("Engineer, Platform, UX"), "engineer platform");
  assert.equal(roleFamily("Engineer, Search, HR"), "engineer search");
  assert.equal(roleFamily("Engineer, Search, QA"), "engineer search");
  assert.equal(roleFamily("Software Engineer - Austin, TX"), "software engineer");
});

test("salaryView keeps UX specialties in separate groups", () => {
  const profile = profileComp({ target_range: "$150K-200K", currency: "USD", minimum: "$140K" });
  const base = { score: "4.0/5", comp_min: 150000, comp_max: 180000, comp_currency: "USD", comp_period: "year", comp_source: "jd_stated" };
  const rows = [
    { ...base, id: 1, company: "Acme", role: "Engineer, Search, UX", location: "Remote" },
    { ...base, id: 2, company: "Acme", role: "Engineer, Platform, UX", location: "Remote" },
  ];
  const v = salaryView(rows, profile);
  assert.deepEqual(
    v.groups.map((g) => [g.key, g.n]).sort(),
    [["engineer platform", 1], ["engineer search", 1]],
  );
});

test("salaryView groups one role posted in two cities under one family", () => {
  const profile = profileComp({ target_range: "$150K-200K", currency: "USD", minimum: "$140K" });
  const base = { score: "4.0/5", comp_min: 150000, comp_max: 180000, comp_currency: "USD", comp_period: "year", comp_source: "jd_stated" };
  const rows = [
    { ...base, id: 1, company: "Acme", role: "Software Engineer - Austin, TX", location: "Austin, TX" },
    { ...base, id: 2, company: "Acme", role: "Software Engineer, Boston, MA", location: "Boston, MA" },
  ];
  const v = salaryView(rows, profile);
  assert.deepEqual(v.groups.map((g) => [g.key, g.n]), [["software engineer", 2]]);
});

test("roleFamily keeps specialties before ambiguous region codes", () => {
  assert.equal(roleFamily("Analyst, Healthcare, PE"), "analyst healthcare");
  assert.equal(roleFamily("Analyst, Software, PE"), "analyst software");
  assert.equal(roleFamily("Technician, Lab, QC"), "technician lab");
  assert.equal(roleFamily("Nurse, Charge, OR"), "nurse charge");
});

test("roleFamily still drops an ambiguous-code City, ST pair when the location confirms it", () => {
  assert.equal(roleFamily("Software Engineer - Portland, OR", "Portland, OR"), "software engineer");
  assert.equal(roleFamily("Software Engineer - Austin, TX", "Austin, TX"), "software engineer");
  assert.equal(roleFamily("Analyst - Charlottetown, PE", "Charlottetown, PE"), "analyst");
  assert.equal(roleFamily("Analyst, Healthcare, PE", "New York, NY"), "analyst healthcare");
});

test("salaryView keeps Healthcare and Software specialties with PE apart", () => {
  const profile = profileComp({ target_range: "$150K-200K", currency: "USD", minimum: "$140K" });
  const base = { score: "4.0/5", comp_min: 150000, comp_max: 180000, comp_currency: "USD", comp_period: "year", comp_source: "jd_stated" };
  const rows = [
    { ...base, id: 1, company: "Acme", role: "Analyst, Healthcare, PE", location: "Remote" },
    { ...base, id: 2, company: "Acme", role: "Analyst, Software, PE", location: "Remote" },
  ];
  const v = salaryView(rows, profile);
  assert.deepEqual(
    v.groups.map((g) => [g.key, g.n]).sort(),
    [["analyst healthcare", 1], ["analyst software", 1]],
  );
});

test("salaryView keeps the confirming city after a semicolon or pipe for role grouping", () => {
  const profile = profileComp({ target_range: "$150K-200K", currency: "USD", minimum: "$140K" });
  const base = { score: "4.0/5", comp_min: 150000, comp_max: 180000, comp_currency: "USD", comp_period: "year", comp_source: "jd_stated" };
  const rows = [
    { ...base, id: 1, company: "Acme", role: "Software Engineer - Portland, OR", location: "Remote; Portland, OR" },
    { ...base, id: 2, company: "Acme", role: "Software Engineer - Austin, TX", location: "Remote | Austin, TX" },
  ];
  const v = salaryView(rows, profile);
  assert.deepEqual(v.groups.map((g) => [g.key, g.n]), [["software engineer", 2]]);
  // Display and location grouping still show the first location only.
  assert.equal(v.rows.find((r) => r.id === "1").location, "Remote");
  assert.deepEqual(salaryView(rows, profile, { groupBy: "location" }).groups.map((g) => [g.key, g.n]), [["Remote", 2]]);
});

test("roleFamily matches a complete city component, not a substring", () => {
  assert.equal(roleFamily("Technician, Lab, QC", "Remote; Labrador City, NL"), "technician lab");
  assert.equal(roleFamily("Software Engineer - Portland, OR", "Remote | Portland, OR"), "software engineer");
  assert.equal(roleFamily("Software Engineer - Portland, OR", "Remote; Portland, OR"), "software engineer");
});

test("salaryView does not let a partial city match remove the specialty", () => {
  const profile = profileComp({ target_range: "$150K-200K", currency: "USD", minimum: "$140K" });
  const base = { score: "4.0/5", comp_min: 150000, comp_max: 180000, comp_currency: "USD", comp_period: "year", comp_source: "jd_stated" };
  const rows = [
    { ...base, id: 1, company: "Acme", role: "Technician, Lab, QC", location: "Remote; Labrador City, NL" },
  ];
  const v = salaryView(rows, profile);
  assert.deepEqual(v.groups.map((g) => [g.key, g.n]), [["technician lab", 1]]);
});

test("salaryView keeps specialties before an unambiguous region code when the location names another city", () => {
  const profile = profileComp({ target_range: "$150K-200K", currency: "USD", minimum: "$140K" });
  const base = { score: "4.0/5", comp_min: 150000, comp_max: 180000, comp_currency: "USD", comp_period: "year", comp_source: "jd_stated" };
  const rows = [
    { ...base, id: 1, company: "Acme", role: "Software Engineer, Infrastructure, NY", location: "New York, NY" },
    { ...base, id: 2, company: "Acme", role: "Software Engineer, Payments, NY", location: "New York, NY" },
  ];
  const v = salaryView(rows, profile);
  assert.deepEqual(
    v.groups.map((g) => [g.key, g.n]).sort(),
    [["software engineer infrastructure", 1], ["software engineer payments", 1]],
  );
});
