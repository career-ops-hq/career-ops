import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { resolvePostingUrl } from "../../src/lib/posting-url.mjs";

test("withPostingDates checks the scan history exists without reading it", () => {
  const source = fs.readFileSync(new URL("../../src/lib/career-ops.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withPostingDates");
  const body = source.slice(start, source.indexOf("\n}\n", start));
  assert.doesNotMatch(body, /read\("data\/scan-history\.tsv"\)/);
  assert.doesNotMatch(body, /existsSync/);
  assert.match(body, /fs\.statSync\(path\.join\(careerOpsRoot\(\), "data", "scan-history\.tsv"\)\)/);
  assert.match(body, /ENOENT/);
});

test("withPostingDates falls back to the Apply Link when the tracker has no URL cell", () => {
  const source = fs.readFileSync(new URL("../../src/lib/career-ops.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function withPostingDates");
  const body = source.slice(start, source.indexOf("\n}\n", start));
  assert.match(body, /resolvePostingUrl\(app\.url, app\.applyLink\)/);
  assert.equal(resolvePostingUrl("", "https://jobs.example.com/apply/123"), "https://jobs.example.com/apply/123");
});
