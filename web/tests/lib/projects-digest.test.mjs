import { test } from "node:test";
import assert from "node:assert/strict";
import { digestEntries } from "../../../add-entry.mjs";
import {
  formatProjectDigestEntry,
  parseArticleDigestProjects,
  validateProjectRecords,
} from "../../src/lib/projects-digest.mjs";

test("validateProjectRecords rejects [null] and non-array skills with actionable format error", () => {
  assert.equal(validateProjectRecords([]).ok, true);
  assert.equal(validateProjectRecords([null]).ok, false);
  assert.match(validateProjectRecords([null]).error, /index 0/);
  assert.equal(validateProjectRecords([{ id: "1", name: "Proj", skills: "Go" }]).ok, false);
  assert.match(validateProjectRecords([{ id: "1", name: "Proj", skills: "Go" }]).error, /skills must be an array/);
});

test("formatProjectDigestEntry round-trips through parseArticleDigestProjects", () => {
  const entry = formatProjectDigestEntry({
    name: "Rate Limiter",
    description: "Token bucket middleware",
    skills: ["Go", "Redis"],
    metrics: "Handled 20k RPS",
    link: "https://github.com/example/limiter",
  });
  const doc = `# Article Digest -- Proof Points\n\n---\n\n${entry}\n`;
  const parsed = parseArticleDigestProjects(doc);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, "Rate Limiter");
  assert.equal(parsed[0].description, "Token bucket middleware");
  assert.deepEqual(parsed[0].skills, ["Go", "Redis"]);
  assert.equal(parsed[0].metrics, "Handled 20k RPS");
  assert.equal(parsed[0].link, "https://github.com/example/limiter");
});

test("parseArticleDigestProjects stops section at level-one heading (parity with core digestEntries)", () => {
  const doc = [
    "## App — Main service",
    "",
    "**Skills:** Go",
    "",
    "# Notes",
    "",
    "**Skills:** Rust",
  ].join("\n");
  const coreEntries = digestEntries(doc);
  assert.equal(coreEntries.length, 1);
  assert.equal(coreEntries[0].name, "App");
  assert.equal(coreEntries[0].end, 4);

  const parsed = parseArticleDigestProjects(doc);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, "App");
  assert.deepEqual(parsed[0].skills, ["Go"]);
  assert.equal(parsed[0].description, "Main service");
});

test("formatProjectDigestEntry rejects reserved heading separators and embedded skill commas", () => {
  assert.throws(
    () => formatProjectDigestEntry({ name: "Foo - Bar", description: "Desc" }),
    /heading separator/i,
  );
  assert.throws(
    () => formatProjectDigestEntry({ name: "Foo — Bar", description: "Desc" }),
    /heading separator/i,
  );
  assert.throws(
    () => formatProjectDigestEntry({ name: "My App", skills: ["C, C++"] }),
    /commas/i,
  );
});

test("formatProjectDigestEntry normalizes CR, U+2028, and U+2029 separators so entries round-trip cleanly", () => {
  for (const sep of ["\r", "\r\n", "\u2028", "\u2029"]) {
    const entry = formatProjectDigestEntry({
      name: "App",
      description: `First${sep}Second`,
    });
    assert.match(entry, /^## App\n\n\*\*Summary:\*\* First Second$/);
    const parsed = parseArticleDigestProjects(`# Article Digest\n\n${entry}\n`);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].name, "App");
    assert.equal(parsed[0].description, "First Second");
  }
});
