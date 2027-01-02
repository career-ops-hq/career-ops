import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverPlugins, pluginRoots, pluginSource } from "../../../plugins/_engine.mjs";
import { consentSurface, hashPluginTree, writeLockEntry } from "../../../plugins/_lock.mjs";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getPlugins, POST: postPlugins } = await import("../../src/app/api/plugins/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-plugins-test-"));
  mkdirSync(path.join(root, "config"), { recursive: true });
  writeFileSync(path.join(root, "plugins.lock"), JSON.stringify({ lockfileVersion: 1, plugins: {} }), "utf8");
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  try {
    await fn({ root });
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCodeRoot;
    rmSync(root, { recursive: true, force: true });
  }
}

function postJson(payload) {
  return postPlugins(
    new Request("http://fixture.invalid/api/plugins", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

function approveBundledPlugin(dataRoot, pluginId) {
  const manifest = discoverPlugins(pluginRoots(CODE_ROOT, dataRoot)).find((m) => m.id === pluginId);
  assert.ok(manifest);
  const tree = hashPluginTree(manifest.dir);
  writeLockEntry(
    dataRoot,
    pluginId,
    {
      source: pluginSource(manifest, CODE_ROOT),
      version: manifest.version || "0.0.0",
      integrity: tree.integrity,
      files: tree.files,
      consent: { ...consentSurface(manifest), acceptedAt: "2027-01-01T00:00:00.000Z" },
    },
    CODE_ROOT,
  );
}

test("plugins GET marks configured true only when all requiredEnv variables exist and exposes no values", async () => {
  await withTempRoot(async () => {
    const envVars = ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "NOTION_ACCESS_TOKEN", "NOTION_PARENT_PAGE_ID", "APIFY_TOKEN"];
    const saved = {};
    for (const k of envVars) {
      saved[k] = process.env[k];
      delete process.env[k];
    }

    try {
      let res = await getPlugins();
      assert.equal(res.status, 200);
      let data = await res.json();
      let gmail = data.plugins.find((p) => p.id === "gmail");
      let h1b = data.plugins.find((p) => p.id === "h1b-sponsor");
      assert.equal(gmail.configured, false);
      assert.deepEqual(gmail.missingEnv, ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"]);
      assert.equal(h1b.configured, true);

      process.env.GMAIL_REFRESH_TOKEN = "some-refresh-token";
      res = await getPlugins();
      data = await res.json();
      gmail = data.plugins.find((p) => p.id === "gmail");
      assert.equal(gmail.configured, false);

      process.env.GMAIL_CLIENT_ID = "some-client-id";
      process.env.GMAIL_CLIENT_SECRET = "some-secret";
      res = await getPlugins();
      const rawText = await res.text();
      assert.doesNotMatch(rawText, /some-refresh-token|some-client-id|some-secret/);
      data = JSON.parse(rawText);
      gmail = data.plugins.find((p) => p.id === "gmail");
      assert.equal(gmail.configured, true);
      assert.deepEqual(gmail.missingEnv, []);
    } finally {
      for (const k of envVars) {
        if (saved[k] !== undefined) process.env[k] = saved[k];
        else delete process.env[k];
      }
    }
  });
});

test("plugins GET returns 500 when config/plugins.yml is invalid YAML or non-mapping", async () => {
  await withTempRoot(async ({ root }) => {
    const pluginsYmlPath = path.join(root, "config", "plugins.yml");

    writeFileSync(pluginsYmlPath, "plugins: [broken", "utf8");
    let res = await getPlugins();
    assert.equal(res.status, 500);
    let data = await res.json();
    assert.match(data.error, /config\/plugins\.yml/);

    writeFileSync(pluginsYmlPath, "- gmail\n- apify\n", "utf8");
    res = await getPlugins();
    assert.equal(res.status, 500);
    data = await res.json();
    assert.match(data.error, /config\/plugins\.yml/);
  });
});

test("plugins POST writes config/plugins.yml (not plugins.json) and blocks unapproved enable", async () => {
  await withTempRoot(async ({ root }) => {
    assert.equal((await postJson("null")).status, 400);
    assert.equal((await postJson({ pluginId: "nonexistent", enabled: true })).status, 400);
    assert.equal((await postJson({ pluginId: "gmail", enabled: "yes" })).status, 400);

    // Unapproved plugin cannot be enabled via web API
    const unapprovedRes = await postJson({ pluginId: "gmail", enabled: true });
    assert.equal(unapprovedRes.status, 403);
    assert.match((await unapprovedRes.json()).error, /node plugins\.mjs enable gmail/);
    assert.equal(existsSync(path.join(root, "config", "plugins.json")), false);

    // Approve in CLI lock -> now toggling off and back on writes config/plugins.yml
    approveBundledPlugin(root, "gmail");

    const enableRes = await postJson({ pluginId: "gmail", enabled: true });
    assert.equal(enableRes.status, 200);
    assert.equal(existsSync(path.join(root, "config", "plugins.json")), false);
    const enabledYml = readFileSync(path.join(root, "config", "plugins.yml"), "utf8");
    assert.match(enabledYml, /gmail:\s*\n\s*enabled:\s*true/);

    let listData = await (await getPlugins()).json();
    let gmail = listData.plugins.find((p) => p.id === "gmail");
    assert.equal(gmail.enabled, true);
    assert.equal(gmail.approved, true);

    const disableRes = await postJson({ pluginId: "gmail", enabled: false });
    assert.equal(disableRes.status, 200);
    const disabledYml = readFileSync(path.join(root, "config", "plugins.yml"), "utf8");
    assert.match(disabledYml, /gmail:\s*\n\s*enabled:\s*false/);

    listData = await (await getPlugins()).json();
    gmail = listData.plugins.find((p) => p.id === "gmail");
    assert.equal(gmail.enabled, false);
    assert.equal(gmail.approved, true);
  });
});
