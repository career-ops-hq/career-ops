// The web's setup verdict treats a profile still carrying the example's
// sample email as not set up, as doctor.mjs does.
//
// Run (from web/):  node --test tests/lib/sample-profile.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { carriesSampleEmail } from "../../src/lib/sample-profile.mjs";

const ROOT = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const EXAMPLE = readFileSync(join(ROOT, "config", "profile.example.yml"), "utf8");

test("an unedited copy of the example is the sample profile", () => {
  assert.equal(carriesSampleEmail(EXAMPLE, EXAMPLE), true);
});

test("the sample email in another case still counts", () => {
  const email = /email:\s*"([^"]+)"/.exec(EXAMPLE)[1];
  assert.equal(carriesSampleEmail(`candidate:\n  full_name: "Alex Doe"\n  email: "${email.toUpperCase()}"\n`, EXAMPLE), true);
});

test("the sample name alone, or a real email, is the user's own profile", () => {
  assert.equal(carriesSampleEmail('candidate:\n  full_name: "Jane Smith"\n  email: ""\n', EXAMPLE), false);
  assert.equal(carriesSampleEmail('candidate:\n  full_name: "Jane Smith"\n  email: "jane.smith@mail.test"\n', EXAMPLE), false);
  assert.equal(carriesSampleEmail("not: [valid", EXAMPLE), false);
});
