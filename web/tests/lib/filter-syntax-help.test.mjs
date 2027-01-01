import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(root, p), "utf8");
const builder = read("src/components/explore/filter-builder.tsx");

test("title boxes explain word:, stem:, +, unless, short words and accents", () => {
  assert.match(builder, /word:agent/);
  assert.match(builder, /stem:agent/);
  assert.match(builder, /engineer \+ platform/);
  assert.match(builder, /alert unless manager \| director/);
  assert.match(builder, /Two- or three-letter words such as coo match as a whole word/);
  assert.match(builder, /accents are ignored/);
});

test("location boxes explain exact: and quoted entries with commas", () => {
  assert.match(builder, /exact:remote matches the whole location string rather than part of it; a remote title can still pass the location filter/);
  assert.match(builder, /An entry with a comma goes in double quotes: \\"Portland, OR\\"\./);
});

test("Explore and the scheduled scan form both render FilterBuilder", () => {
  assert.match(read("src/components/explore/explorer-view.tsx"), /<FilterBuilder\b/);
  assert.match(read("src/components/scheduled-scans/create-job-modal.tsx"), /<FilterBuilder\b/);
  assert.match(read("src/components/scheduled-scans/edit-job-modal.tsx"), /<FilterBuilder\b/);
});
