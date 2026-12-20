import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOOK_KINDS } from "../../../plugins/_engine.mjs";
import { KNOWN_PLUGINS, buildPluginStatuses, readEnabledPluginIds } from "../../src/lib/plugins-config.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("readEnabledPluginIds handles missing, valid, and malformed config files", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "career-ops-plugins-cfg-"));
  try {
    const missing = path.join(dir, "plugins.json");
    assert.deepEqual(readEnabledPluginIds(missing), { ok: true, ids: [] });

    writeFileSync(missing, JSON.stringify(["gmail", 123, "apify"]), "utf8");
    assert.deepEqual(readEnabledPluginIds(missing), { ok: true, ids: ["gmail", "apify"] });

    writeFileSync(missing, "{broken", "utf8");
    assert.equal(readEnabledPluginIds(missing).ok, false);

    writeFileSync(missing, JSON.stringify({ enabled: true }), "utf8");
    assert.equal(readEnabledPluginIds(missing).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildPluginStatuses derives enabled and configured flags cleanly", () => {
  const list = buildPluginStatuses(["h1b-sponsor", "apify"], { APIFY_TOKEN: "secret-value" });
  const apify = list.find((p) => p.id === "apify");
  const gmail = list.find((p) => p.id === "gmail");
  const h1b = list.find((p) => p.id === "h1b-sponsor");
  assert.equal(apify?.enabled, true);
  assert.equal(apify?.configured, true);
  assert.equal(gmail?.enabled, false);
  assert.equal(gmail?.configured, false);
  assert.equal(h1b?.enabled, true);
  assert.equal(h1b?.configured, true);
});

test("KNOWN_PLUGINS hooks and requiredEnv match each bundled plugin manifest and HOOK_KINDS", () => {
  for (const plugin of KNOWN_PLUGINS) {
    const manifestPath = path.join(CODE_ROOT, "plugins", plugin.id, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(plugin.hooks, manifest.hooks, `hooks drift for ${plugin.id}`);
    assert.deepEqual(plugin.requiredEnv, manifest.requiredEnv, `requiredEnv drift for ${plugin.id}`);
    for (const hook of plugin.hooks) {
      assert.ok(HOOK_KINDS.includes(hook), `unsupported hook '${hook}' on ${plugin.id}`);
    }
  }
});
