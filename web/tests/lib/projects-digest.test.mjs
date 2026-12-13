import { test } from "node:test";
import assert from "node:assert/strict";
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
