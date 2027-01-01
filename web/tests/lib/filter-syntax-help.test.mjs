import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compileKeyword, compileNegativeKeyword, foldTitle } from "../../../title-keywords.mjs";
import { NB_MESSAGES } from "../../src/lib/i18n/nb.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(root, p), "utf8");
const builder = read("src/components/explore/filter-builder.tsx");
const TITLE_HINT = 'Title syntax: word:agent matches the whole word only, so "Agentforce" does not match; stem:agent matches words that start with it, so "Agentforce" does; engineer + platform requires every term in the title. Automatic whole-word matching applies only to two- or three-letter Latin keywords such as coo; other short keywords, such as 工程, match anywhere in a word; accents are ignored.';
const EXCLUDE_HINT = 'Exclude syntax: word:intern matches the whole word only; alert unless manager | director drops "alert" unless an exception term is in the title. Exception terms match as substrings, so manager also matches inside "Managerial"; use word:manager | word:director to match whole words only.';

test("title boxes explain word:, stem:, +, unless, short Latin words, substring exceptions and accents", () => {
  assert.ok(builder.includes(TITLE_HINT));
  assert.ok(builder.includes(EXCLUDE_HINT));
});

test("documented short-word and exception semantics match the title matcher", () => {
  const match = (kw, title) => compileKeyword(foldTitle(kw))(foldTitle(title));
  assert.equal(match("coo", "Coordinator"), false);
  assert.equal(match("coo", "COO"), true);
  assert.equal(match("工程", "高级工程师"), true);
  const negative = (kw, title) => compileNegativeKeyword(foldTitle(kw))(foldTitle(title));
  assert.equal(negative("alert unless manager | director", "Alert Managerial Analyst"), false);
  assert.equal(negative("alert unless word:manager | word:director", "Alert Managerial Analyst"), true);
});

test("Norwegian hints keep the qualified short-word and substring exception guidance", () => {
  assert.match(NB_MESSAGES[TITLE_HINT] ?? "", /Automatisk matching på hele ord gjelder bare for latinske søkeord på to eller tre bokstaver/);
  assert.match(NB_MESSAGES[TITLE_HINT] ?? "", /andre korte søkeord, som 工程, matcher inne i et ord/);
  assert.match(NB_MESSAGES[EXCLUDE_HINT] ?? "", /Unntaksord matcher som delstrenger/);
  assert.match(NB_MESSAGES[EXCLUDE_HINT] ?? "", /manager matcher også inne i "Managerial"/);
  assert.match(NB_MESSAGES[EXCLUDE_HINT] ?? "", /word:manager \| word:director for å matche bare hele ord/);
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
