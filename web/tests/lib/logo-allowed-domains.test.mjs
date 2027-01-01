// web/tests/lib/logo-allowed-domains.test.mjs — domain allowlist for /api/logo.
//
// Run:  node --test web/tests/lib/logo-allowed-domains.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isAllowedLogoDomain } from "../../src/lib/core/logo-allowed-domains.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const COMPANY_TS = readFileSync(join(__dirname, "../../src/lib/company.ts"), "utf8");

test("curated brand domains are allowed", () => {
  for (const d of ["openai.com", "notion.so", "mistral.ai", "github.com"]) {
    assert.ok(isAllowedLogoDomain(d), `${d} should be allowed`);
    assert.ok(isAllowedLogoDomain(d.toUpperCase()), `${d} uppercase should be allowed`);
  }
});

test("private/metadata addresses are refused", () => {
  for (const d of [
    "169.254.169.254",
    "127.0.0.1",
    "localhost",
    "10.0.0.1",
    "192.168.1.1",
    "172.16.0.1",
    "0.0.0.0",
    "metadata.google.internal",
  ]) {
    assert.ok(!isAllowedLogoDomain(d), `${d} should NOT be allowed`);
  }
});

test("arbitrary attacker-supplied domains are refused", () => {
  for (const d of [
    "evil.com",
    "attacker-controlled.xyz",
    "google.com.evil.com",
    "not-in-the-list.example",
  ]) {
    assert.ok(!isAllowedLogoDomain(d), `${d} should NOT be allowed`);
  }
});

test("empty or non-string input is refused", () => {
  assert.ok(!isAllowedLogoDomain(""));
  assert.ok(!isAllowedLogoDomain(null));
  assert.ok(!isAllowedLogoDomain(undefined));
});

test("allowlist covers every curated brand domain from company.ts", () => {
  // Parse the curated map out of company.ts: key -> domain pairs. Keys are
  // written both bare (zoom: "zoom.us") and quoted ("at&t": "att.com"), so
  // the pattern reads both forms — quoted-only matching skipped most of
  // the map, and dropping zoom.us from the allowlist went unnoticed.
  const mapBody = COMPANY_TS.slice(
    COMPANY_TS.indexOf("const DOMAIN_OVERRIDES"),
    COMPANY_TS.indexOf("};", COMPANY_TS.indexOf("const DOMAIN_OVERRIDES")) + 2,
  );
  const pairs = mapBody.matchAll(/(?:"([^"]+)"|([A-Za-z0-9_]+))\s*:\s*"([^"]+)"/g);
  const curated = new Set();
  for (const [, , , domain] of pairs) curated.add(domain);
  assert.ok(curated.size > 0, "curated map parsed to at least one domain");
  assert.ok(curated.has("zoom.us"), "bare keys are read (zoom -> zoom.us)");
  for (const domain of curated) {
    assert.ok(isAllowedLogoDomain(domain), `${domain} from curated map is allowed`);
  }
});
