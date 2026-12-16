// The Config page's read-only config view: secrets never reach the page, and
// only files inside the user's data folder are shown.
//
// Run: npm test -- tests/lib/config-files.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as yaml from "js-yaml";
import {
  FROM_ENV, REDACTED, careerOpsEnvFlags, isSecretKey, readConfigFile, redactConfig,
} from "../../src/lib/config-files.mjs";

test("isSecretKey matches whole words only", () => {
  for (const k of ["api_key", "apiKey", "APIKEY", "refresh_token", "client_secret", "password", "session-cookie", "keys"]) {
    assert.equal(isSecretKey(k), true, k);
  }
  for (const k of ["keywords", "keyword_boost", "monkey", "tokenizer_name", "title_filter", "full_name"]) {
    assert.equal(isSecretKey(k), false, k);
  }
});

test("redactConfig hides secret keys, env references and URL query secrets", () => {
  const out = redactConfig({
    plugins: { notion: { enabled: true, api_key: "sk-live-123", label: "Job Leads" } },
    gmail: { client_secret: "abc", refresh_token: "def", password: "" },
    nested: [{ cookie: "sid=1" }, { name: "x" }],
    from_env: "${NOTION_ACCESS_TOKEN}",
    bare_env: "$APIFY_TOKEN",
    env_prefix: "env:SERPER_KEY",
    url: "https://api.example.com/jobs?q=sre&token=abc123&page=2",
    comp: "$150K-200K",
    keywords: ["kubernetes", "go"],
  });
  assert.equal(out.plugins.notion.api_key, REDACTED);
  assert.equal(out.plugins.notion.label, "Job Leads");
  assert.equal(out.plugins.notion.enabled, true);
  assert.equal(out.gmail.client_secret, REDACTED);
  assert.equal(out.gmail.refresh_token, REDACTED);
  assert.equal(out.gmail.password, "", "an empty value shows as unset, not as hidden");
  assert.equal(out.nested[0].cookie, REDACTED);
  assert.equal(out.from_env, FROM_ENV);
  assert.equal(out.bare_env, FROM_ENV);
  assert.equal(out.env_prefix, FROM_ENV);
  assert.equal(out.url, `https://api.example.com/jobs?q=sre&token=${REDACTED}&page=2`);
  assert.equal(out.comp, "$150K-200K");
  assert.deepEqual(out.keywords, ["kubernetes", "go"]);
});

test("a nested secret mapping is hidden whole", () => {
  const out = redactConfig({ secrets: { a: "1", b: "2" } });
  assert.equal(out.secrets, REDACTED);
});

function makeRoot() {
  const base = mkdtempSync(join(tmpdir(), "co-config-files-"));
  const root = join(base, "data");
  mkdirSync(join(root, "config"), { recursive: true });
  mkdirSync(join(root, "data"), { recursive: true });
  return { base, root };
}

test("readConfigFile redacts and drops comments from the source", () => {
  const { base, root } = makeRoot();
  try {
    writeFileSync(
      join(root, "config/plugins.yml"),
      "# my key was sk-pasted-in-a-comment\nplugins:\n  apify:\n    enabled: true\n    api_token: sk-real\n",
    );
    const r = readConfigFile(root, join(root, "config/plugins.yml"));
    assert.equal(r.status, "ok");
    assert.ok(!r.text.includes("sk-"), r.text);
    assert.deepEqual(r.doc, { plugins: { apify: { enabled: true, api_token: REDACTED } } });
    assert.deepEqual(yaml.load(r.text), { plugins: { apify: { enabled: true, api_token: REDACTED } } });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readConfigFile reports missing and parse errors without content", () => {
  const { base, root } = makeRoot();
  try {
    assert.deepEqual(readConfigFile(root, join(root, "portals.yml")), { status: "missing" });
    writeFileSync(join(root, "portals.yml"), "title_filter: [unclosed\n");
    const r = readConfigFile(root, join(root, "portals.yml"));
    assert.equal(r.status, "error");
    assert.equal(r.text, undefined);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readConfigFile refuses files outside the data folder, symlinks included", () => {
  const { base, root } = makeRoot();
  try {
    const other = join(base, "other-user");
    mkdirSync(join(other, "config"), { recursive: true });
    writeFileSync(join(other, "config/profile.yml"), "candidate:\n  full_name: Someone Else\n");
    assert.deepEqual(readConfigFile(root, join(other, "config/profile.yml")), { status: "outside" });
    assert.deepEqual(readConfigFile(root, join(root, "../other-user/config/profile.yml")), { status: "outside" });
    symlinkSync(join(other, "config/profile.yml"), join(root, "config/profile.yml"));
    assert.deepEqual(readConfigFile(root, join(root, "config/profile.yml")), { status: "outside" });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readConfigFile reads a comment-only file as an empty config", () => {
  const { base, root } = makeRoot();
  try {
    writeFileSync(join(root, "portals.yml"), "# Filters for Riverbend Labs\n# title_filter:\n#   positive: []\n");
    const r = readConfigFile(root, join(root, "portals.yml"));
    assert.equal(r.status, "ok");
    assert.deepEqual(r.doc, {});
    writeFileSync(join(root, "portals.yml"), "# header\ntitle_filter: [unclosed\n");
    assert.equal(readConfigFile(root, join(root, "portals.yml")).status, "error", "malformed YAML still fails");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readConfigFile shows only the picked key of the scheduled-jobs store", () => {
  const { base, root } = makeRoot();
  try {
    writeFileSync(
      join(root, "data/scheduled-jobs.json"),
      JSON.stringify({ jobs: [{ id: "j1", cadence: "daily", webhook: "https://x.test/h?key=abc" }], runs: [{ id: "r1" }], queue: [] }),
    );
    const r = readConfigFile(root, join(root, "data/scheduled-jobs.json"), { format: "json", pick: "jobs" });
    assert.equal(r.status, "ok");
    const doc = yaml.load(r.text);
    assert.deepEqual(r.doc, doc);
    assert.deepEqual(Object.keys(doc), ["jobs"]);
    assert.equal(doc.jobs[0].webhook, `https://x.test/h?key=${REDACTED}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("careerOpsEnvFlags lists set CAREER_OPS_* names only", () => {
  const flags = careerOpsEnvFlags({ CAREER_OPS_DATA_DIR: "/app/userdata", CAREER_OPS_EMPTY: "", HOME: "/h", APIFY_TOKEN: "x" });
  assert.deepEqual(flags, ["CAREER_OPS_DATA_DIR"]);
});
