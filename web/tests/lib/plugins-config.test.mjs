import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverPlugins, lockGate, pluginRoots, pluginSource } from "../../../plugins/_engine.mjs";
import { consentSurface, hashPluginTree, readLock, writeLockEntry } from "../../../plugins/_lock.mjs";
import {
  isPluginApprovedForEnable,
  listPluginStatuses,
  setPluginEnabledState,
} from "../../src/lib/plugins-config.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function makeDataRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-plugins-cfg-"));
  mkdirSync(path.join(root, "config"), { recursive: true });
  writeFileSync(path.join(root, "plugins.lock"), JSON.stringify({ lockfileVersion: 1, plugins: {} }), "utf8");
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

    // Absent plugins.yml -> all discovered plugins off, none approved, no runtime refusal
    const emptyRes = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    assert.equal(emptyRes.ok, true);
    const apify0 = emptyRes.plugins.find((p) => p.id === "apify");
    const h1b0 = emptyRes.plugins.find((p) => p.id === "h1b-sponsor");
    assert.equal(apify0.enabled, false);
    assert.equal(apify0.configured, true);
    assert.equal(apify0.active, false);
    assert.equal(apify0.approved, false);
    assert.equal(apify0.blockedReason, null);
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
    assert.equal(apify.blockedReason, null);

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

test("listPluginStatuses reads dataRoot/.env live without mutating process.env", async () => {
  const root = makeDataRoot();
  const prevApify = process.env.APIFY_TOKEN;
  delete process.env.APIFY_TOKEN;
  try {
    writeFileSync(
      path.join(root, "config", "plugins.yml"),
      "plugins:\n  apify:\n    enabled: true\n",
      "utf8",
    );

    let res = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    assert.equal(res.plugins.find((p) => p.id === "apify").active, false);

    // Adding key to .env activates without restarting or caching in process.env
    writeFileSync(path.join(root, ".env"), "APIFY_TOKEN=from-dotenv-file\n", "utf8");
    res = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    assert.equal(res.plugins.find((p) => p.id === "apify").active, true);
    assert.equal(process.env.APIFY_TOKEN, undefined);

    // Removing key from .env takes effect immediately on next request
    rmSync(path.join(root, ".env"));
    res = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    assert.equal(res.plugins.find((p) => p.id === "apify").active, false);
  } finally {
    if (prevApify === undefined) delete process.env.APIFY_TOKEN;
    else process.env.APIFY_TOKEN = prevApify;
    rmSync(root, { recursive: true, force: true });
  }
});

test("lockGate automatic repin preserves acceptedAt and local drift sets blockedReason", () => {
  const dataRoot = makeDataRoot();
  const fakeCodeRoot = mkdtempSync(path.join(tmpdir(), "career-ops-plugins-code-"));
  try {
    writeFileSync(path.join(fakeCodeRoot, "plugins.lock"), JSON.stringify({ lockfileVersion: 1, plugins: {} }), "utf8");
    mkdirSync(path.join(fakeCodeRoot, "plugins", "h1b-sponsor"), { recursive: true });
    cpSync(path.join(CODE_ROOT, "plugins", "h1b-sponsor"), path.join(fakeCodeRoot, "plugins", "h1b-sponsor"), {
      recursive: true,
    });

    const manifestPath = path.join(fakeCodeRoot, "plugins", "h1b-sponsor", "manifest.json");
    const manifestV1 = discoverPlugins(pluginRoots(fakeCodeRoot, dataRoot)).find((m) => m.id === "h1b-sponsor");
    const treeV1 = hashPluginTree(manifestV1.dir);
    const stamped = "2027-01-01T12:00:00.000Z";
    writeLockEntry(
      dataRoot,
      "h1b-sponsor",
      {
        source: "bundled",
        version: manifestV1.version,
        integrity: treeV1.integrity,
        files: treeV1.files,
        consent: { ...consentSurface(manifestV1), acceptedAt: stamped },
      },
      fakeCodeRoot,
    );

    // Benign version bump triggers lockGate repin(), which must preserve acceptedAt
    const rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    rawManifest.version = "99.0.0";
    writeFileSync(manifestPath, JSON.stringify(rawManifest, null, 2), "utf8");
    const manifestV2 = discoverPlugins(pluginRoots(fakeCodeRoot, dataRoot)).find((m) => m.id === "h1b-sponsor");
    assert.equal(lockGate(manifestV2, fakeCodeRoot, dataRoot).load, true);

    const repinned = readLock(dataRoot, fakeCodeRoot).plugins["h1b-sponsor"];
    assert.equal(repinned.consent?.acceptedAt, stamped);
    assert.equal(isPluginApprovedForEnable(manifestV2, repinned, { diffPlugin: () => ({ status: "match" }) }, "bundled"), true);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
    rmSync(fakeCodeRoot, { recursive: true, force: true });
  }
});

test("listPluginStatuses reports read-only integrity block when enabled local plugin drifts without bump", async () => {
  const root = makeDataRoot();
  try {
    const localDir = path.join(root, "plugins.local", "local-check");
    mkdirSync(localDir, { recursive: true });
    writeFileSync(
      path.join(localDir, "manifest.json"),
      JSON.stringify({
        id: "local-check",
        name: "Local Check",
        version: "1.0.0",
        apiVersion: 1,
        description: "Local test plugin",
        hooks: ["ingest"],
        requiredEnv: [],
        allowedHosts: [],
        humanInTheLoop: true,
      }),
      "utf8",
    );
    writeFileSync(path.join(localDir, "index.mjs"), "export function run() { return []; }\n", "utf8");

    const manifest = discoverPlugins(pluginRoots(CODE_ROOT, root)).find((m) => m.id === "local-check");
    const tree = hashPluginTree(manifest.dir);
    writeLockEntry(
      root,
      "local-check",
      {
        source: "local",
        version: "1.0.0",
        integrity: tree.integrity,
        files: tree.files,
        consent: { ...consentSurface(manifest), acceptedAt: "2027-01-01T00:00:00.000Z" },
      },
      CODE_ROOT,
    );
    writeFileSync(
      path.join(root, "config", "plugins.yml"),
      "plugins:\n  local-check:\n    enabled: true\n",
      "utf8",
    );

    let statusRes = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    let item = statusRes.plugins.find((p) => p.id === "local-check");
    assert.equal(item.enabled, true);
    assert.equal(item.active, true);
    assert.equal(item.blockedReason, null);

    // Mutate plugin code without bumping version -> engine refuses load -> active=false + blockedReason
    writeFileSync(path.join(localDir, "index.mjs"), "export function run() { return [{ evil: true }]; }\n", "utf8");
    statusRes = await listPluginStatuses({ dataRoot: root, codeRoot: CODE_ROOT });
    item = statusRes.plugins.find((p) => p.id === "local-check");
    assert.equal(item.enabled, true);
    assert.equal(item.active, false);
    assert.match(item.blockedReason || "", /node plugins\.mjs trust local-check/);
  } finally {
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
