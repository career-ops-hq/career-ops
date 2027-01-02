import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverPlugins, pluginRoots, pluginSource } from "../../../plugins/_engine.mjs";
import { consentSurface, hashPluginTree, writeLockEntry } from "../../../plugins/_lock.mjs";
import {
  isPluginApprovedForEnable,
  listPluginStatuses,
  setPluginEnabledState,
} from "../../src/lib/plugins-config.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function makeDataRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-plugins-cfg-"));
  mkdirSync(path.join(root, "config"), { recursive: true });
  return root;
}

function approveBundledPlugin(dataRoot, pluginId, { acceptedAt = "2027-01-01T00:00:00.000Z" } = {}) {
  const manifest = discoverPlugins(pluginRoots(CODE_ROOT, dataRoot)).find((m) => m.id === pluginId);
  assert.ok(manifest, `expected bundled manifest for ${pluginId}`);
  const tree = hashPluginTree(manifest.dir);
  const consent = { ...consentSurface(manifest), ...(acceptedAt ? { acceptedAt } : {}) };
  writeLockEntry(
    dataRoot,
    pluginId,
    {
      source: pluginSource(manifest, CODE_ROOT),
      version: manifest.version || "0.0.0",
      integrity: tree.integrity,
      files: tree.files,
      consent,
    },
    CODE_ROOT,
  );
  return manifest;
}

test("listPluginStatuses reads config/plugins.yml via pluginStatus() and rejects malformed YAML", async () => {
  const root = makeDataRoot();
  const prevApify = process.env.APIFY_TOKEN;
  try {
    process.env.APIFY_TOKEN = "test-apify-token";

    // Absent plugins.yml -> all discovered plugins off, none approved
    const emptyRes = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    assert.equal(emptyRes.ok, true);
    const apify0 = emptyRes.plugins.find((p) => p.id === "apify");
    const h1b0 = emptyRes.plugins.find((p) => p.id === "h1b-sponsor");
    assert.equal(apify0.enabled, false);
    assert.equal(apify0.configured, true);
    assert.equal(apify0.active, false);
    assert.equal(apify0.approved, false);
    assert.equal(h1b0.enabled, false);
    assert.equal(h1b0.configured, true);

    // Enabled in plugins.yml without env keys -> enabled=true, configured=false, active=false
    writeFileSync(
      path.join(root, "config", "plugins.yml"),
      "plugins:\n  gmail:\n    enabled: true\n  apify:\n    enabled: true\n",
      "utf8",
    );
    delete process.env.GMAIL_CLIENT_ID;
    const cfgRes = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    assert.equal(cfgRes.ok, true);
    const gmail = cfgRes.plugins.find((p) => p.id === "gmail");
    const apify = cfgRes.plugins.find((p) => p.id === "apify");
    assert.equal(gmail.enabled, true);
    assert.equal(gmail.configured, false);
    assert.equal(gmail.active, false);
    assert.ok(gmail.missingEnv.includes("GMAIL_CLIENT_ID"));
    assert.equal(apify.enabled, true);
    assert.equal(apify.configured, true);
    assert.equal(apify.active, true);

    // Corrupt plugins.yml -> fails cleanly without falling back to all disabled
    writeFileSync(path.join(root, "config", "plugins.yml"), "plugins: [broken", "utf8");
    const brokenRes = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    assert.equal(brokenRes.ok, false);
    assert.equal(brokenRes.status, 500);
  } finally {
    if (prevApify === undefined) delete process.env.APIFY_TOKEN;
    else process.env.APIFY_TOKEN = prevApify;
    rmSync(root, { recursive: true, force: true });
  }
});

test("isPluginApprovedForEnable requires plugins.lock consent with acceptedAt and rejects widened surface", async () => {
  const root = makeDataRoot();
  try {
    const manifest = discoverPlugins(pluginRoots(CODE_ROOT, root)).find((m) => m.id === "gmail");
    const tree = hashPluginTree(manifest.dir);
    const lockMod = await import("../../../plugins/_lock.mjs");

    // Unpinned
    assert.equal(isPluginApprovedForEnable(manifest, undefined, lockMod, "bundled"), false);

    // Installed without --confirm (no acceptedAt)
    assert.equal(
      isPluginApprovedForEnable(
        manifest,
        { source: "bundled", version: manifest.version, integrity: tree.integrity, files: tree.files, consent: consentSurface(manifest) },
        lockMod,
        "bundled",
      ),
      false,
    );

    // Widened requiredEnv since consent
    assert.equal(
      isPluginApprovedForEnable(
        manifest,
        {
          source: "bundled",
          version: manifest.version,
          integrity: tree.integrity,
          files: tree.files,
          consent: { allowedHosts: manifest.allowedHosts, requiredEnv: [], acceptedAt: "2027-01-01T00:00:00.000Z" },
        },
        lockMod,
        "bundled",
      ),
      false,
    );

    // Valid consent with acceptedAt
    approveBundledPlugin(root, "gmail");
    const lockData = lockMod.readLock(root, CODE_ROOT);
    assert.equal(isPluginApprovedForEnable(manifest, lockData.plugins.gmail, lockMod, "bundled"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setPluginEnabledState delegates to setPluginEnabled, preserves settings, and enforces approval", async () => {
  const root = makeDataRoot();
  try {
    // Refuses enabling when unapproved and creates no plugins.json / plugins.yml
    const refused = await setPluginEnabledState({
      dataRoot: root,
      codeRoot: CODE_ROOT,
      pluginId: "notion",
      enabled: true,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 403);
    assert.match(refused.error, /node plugins\.mjs enable notion/);

    // Existing YAML settings stay intact when toggling off then back on (after CLI approval)
    writeFileSync(
      path.join(root, "config", "plugins.yml"),
      "plugins:\n  notion:\n    enabled: true\n    database_id: db-123\n",
      "utf8",
    );
    const offRes = await setPluginEnabledState({
      dataRoot: root,
      codeRoot: CODE_ROOT,
      pluginId: "notion",
      enabled: false,
    });
    assert.equal(offRes.ok, true);
    let ymlText = readFileSync(path.join(root, "config", "plugins.yml"), "utf8");
    assert.match(ymlText, /enabled:\s*false/);
    assert.match(ymlText, /database_id:\s*db-123/);

    // Cannot re-enable without CLI approval in plugins.lock
    const blockedReEnable = await setPluginEnabledState({
      dataRoot: root,
      codeRoot: CODE_ROOT,
      pluginId: "notion",
      enabled: true,
    });
    assert.equal(blockedReEnable.ok, false);
    assert.equal(blockedReEnable.status, 403);

    // Once approved in plugins.lock, re-enabling works via setPluginEnabled
    approveBundledPlugin(root, "notion");
    const onRes = await setPluginEnabledState({
      dataRoot: root,
      codeRoot: CODE_ROOT,
      pluginId: "notion",
      enabled: true,
    });
    assert.equal(onRes.ok, true);
    ymlText = readFileSync(path.join(root, "config", "plugins.yml"), "utf8");
    assert.match(ymlText, /enabled:\s*true/);
    assert.match(ymlText, /database_id:\s*db-123/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
