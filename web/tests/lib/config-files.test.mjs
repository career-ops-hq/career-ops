// The Config page's read-only config view: secrets never reach the page, and
// only files inside the user's data folder are shown.
//
// Run: npm test -- tests/lib/config-files.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as yaml from "js-yaml";
import {
  FROM_ENV, PROFILE_ALLOW, REDACTED, careerOpsEnvFlags, isSecretKey, readConfigFile, redactConfig,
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

test("readConfigFile refuses files outside the data folder, symlinks included", (t) => {
  const { base, root } = makeRoot();
  try {
    const other = join(base, "other-user");
    mkdirSync(join(other, "config"), { recursive: true });
    writeFileSync(join(other, "config/profile.yml"), "candidate:\n  full_name: Someone Else\n");
    assert.deepEqual(readConfigFile(root, join(other, "config/profile.yml")), { status: "outside" });
    assert.deepEqual(readConfigFile(root, join(root, "../other-user/config/profile.yml")), { status: "outside" });
    try {
      symlinkSync(join(other, "config/profile.yml"), join(root, "config/profile.yml"));
    } catch (e) {
      // Windows refuses a file symlink without admin rights or Developer Mode.
      if (e?.code !== "EPERM" || e?.syscall !== "symlink") throw e;
      t.diagnostic("symlink leg skipped: no symlink privilege (EPERM)");
      return;
    }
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

test("redactConfig hides the user and password part of a URL", () => {
  const out = redactConfig({
    a: "https://alice:hunter2@example.com/feed?q=sre",
    b: "https://token-only@example.com/x",
    c: "https://example.com/plain",
  });
  assert.equal(out.a, `https://${REDACTED}@example.com/feed?q=sre`);
  assert.equal(out.b, `https://${REDACTED}@example.com/x`);
  assert.equal(out.c, "https://example.com/plain");
});

test("redactConfig redacts through the last @ of the URL authority only", () => {
  const out = redactConfig({
    a: "https://us@er:pa@ss@example.com/x",
    b: "https://example.com/p@th?e=a@b#f@g",
  });
  assert.equal(out.a, `https://${REDACTED}@example.com/x`);
  assert.equal(out.b, "https://example.com/p@th?e=a@b#f@g");
});

test("redactConfig reads percent-encoded query names before the secret check", () => {
  const out = redactConfig({ u: "https://x.example/?%74oken=sk-demo&q=1&%E0=zzz" });
  assert.ok(!out.u.includes("sk-demo"), out.u);
  assert.ok(!out.u.includes("zzz"), out.u);
  assert.ok(out.u.includes("q=1"), out.u);
});

test("readConfigFile shows fixed parse-error text with no file content", () => {
  const { base, root } = makeRoot();
  try {
    writeFileSync(join(root, "a.json"), '{"password": "hunter2-leak" oops}');
    const j = readConfigFile(root, join(root, "a.json"), { format: "json" });
    assert.equal(j.status, "error");
    assert.ok(!String(j.error).includes("hunter2-leak"), j.error);
    assert.match(j.error, /^Could not parse this file\./);
    writeFileSync(join(root, "portals.yml"), "password: hunter2-leak\nbad: [unclosed\n");
    const y = readConfigFile(root, join(root, "portals.yml"));
    assert.equal(y.status, "error");
    assert.ok(!String(y.error).includes("hunter2-leak"), y.error);
    assert.ok(!String(y.error).includes("unclosed"), y.error);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readConfigFile returns an error status for a YAML alias that contains itself", () => {
  const { base, root } = makeRoot();
  try {
    writeFileSync(join(root, "portals.yml"), "a: &x\n  self: *x\n");
    const r = readConfigFile(root, join(root, "portals.yml"));
    assert.equal(r.status, "error");
    assert.equal(r.text, undefined);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("privacyConfigPath matches getPrivacyConfigPath for default, relative, absolute and blank overrides", async () => {
  const { getPrivacyConfigPath } = await import("../../../lib/privacy-guard.mjs");
  const { privacyConfigPath } = await import("../../src/lib/config-files.mjs");
  const { base, root } = makeRoot();
  const saved = { root: process.env.CAREER_OPS_ROOT, priv: process.env.CAREER_OPS_PRIVACY };
  try {
    process.env.CAREER_OPS_ROOT = root;
    for (const v of [undefined, "", "   ", "alt/privacy.yml", join(base, "abs.yml")]) {
      if (v === undefined) delete process.env.CAREER_OPS_PRIVACY; else process.env.CAREER_OPS_PRIVACY = v;
      assert.equal(privacyConfigPath(root), getPrivacyConfigPath(), JSON.stringify(v));
    }
  } finally {
    for (const [k, v] of [["CAREER_OPS_ROOT", saved.root], ["CAREER_OPS_PRIVACY", saved.priv]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(base, { recursive: true, force: true });
  }
});

test("readConfigFile with PROFILE_ALLOW keeps the target range and drops the walk-away and current package", () => {
  const { base, root } = makeRoot();
  try {
    writeFileSync(
      join(root, "config/profile.yml"),
      [
        "target_roles:",
        "  primary: [SRE]",
        "compensation:",
        "  target_range: '$150K-200K'",
        "  currency: USD",
        "  minimum: '$120K'",
        "  location_flexibility: Remote",
        "  current:",
        "    base: 140000",
        "  future_field: 1",
        "",
      ].join("\n"),
    );
    const r = readConfigFile(root, join(root, "config/profile.yml"), { allow: PROFILE_ALLOW });
    assert.equal(r.status, "ok");
    assert.deepEqual(r.doc.compensation, { target_range: "$150K-200K", currency: "USD", location_flexibility: "Remote" });
    assert.deepEqual(r.doc.target_roles, { primary: ["SRE"] });
    assert.doesNotMatch(r.text, /120K|140000|future_field/);
    const unlimited = readConfigFile(root, join(root, "config/profile.yml"));
    assert.equal(unlimited.doc.compensation.minimum, "$120K", "a file with no allowlist is unchanged");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a compensation section that is not a mapping is not shown", () => {
  const { base, root } = makeRoot();
  try {
    writeFileSync(join(root, "config/profile.yml"), "compensation: '$120K walk-away'\n");
    const r = readConfigFile(root, join(root, "config/profile.yml"), { allow: PROFILE_ALLOW });
    assert.equal(r.status, "ok");
    assert.deepEqual(r.doc, {});
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("an allowlisted file whose root is not a mapping is rejected, and an empty file still shows empty", () => {
  const { base, root } = makeRoot();
  try {
    const file = join(root, "config/profile.yml");
    writeFileSync(file, "- compensation:\n    minimum: 120000\n    current:\n      base: 140000\n");
    const seq = readConfigFile(root, file, { allow: PROFILE_ALLOW });
    assert.equal(seq.status, "error");
    assert.equal(seq.doc, undefined);
    assert.doesNotMatch(JSON.stringify(seq), /120000|140000/);
    writeFileSync(file, "just a scalar 120000\n");
    assert.equal(readConfigFile(root, file, { allow: PROFILE_ALLOW }).status, "error");
    writeFileSync(file, "");
    const empty = readConfigFile(root, file, { allow: PROFILE_ALLOW });
    assert.equal(empty.status, "ok");
    assert.deepEqual(empty.doc, {});
    writeFileSync(file, "- a\n- b\n");
    assert.equal(readConfigFile(root, file).status, "ok", "a file with no allowlist is unchanged");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readConfigFile does not follow a file swapped for a symlink after the confinement check", () => {
  const base = mkdtempSync(join(tmpdir(), "cfg-race-"));
  const root = join(base, "data");
  const outside = join(base, "outside.yml");
  mkdirSync(join(root, "config"), { recursive: true });
  const file = join(root, "config/profile.yml");
  writeFileSync(file, "name: inside\n");
  writeFileSync(outside, "name: leaked-outside\n");
  const real = fs.realpathSync(file);
  const swap = () => {
    renameSync(real, `${real}.orig`);
    symlinkSync(outside, real);
  };
  const origOpen = fs.openSync;
  const origRead = fs.readFileSync;
  let swapped = false;
  const once = (orig) => (p, ...rest) => {
    if (!swapped && p === real) {
      swapped = true;
      swap();
    }
    return orig(p, ...rest);
  };
  fs.openSync = once(origOpen);
  fs.readFileSync = once(origRead);
  try {
    const r = readConfigFile("" + root, "config/profile.yml");
    assert.doesNotMatch(JSON.stringify(r), /leaked-outside/);
  } finally {
    fs.openSync = origOpen;
    fs.readFileSync = origRead;
    rmSync(base, { recursive: true, force: true });
  }
});
