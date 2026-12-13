import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPluginStatuses, readEnabledPluginIds } from "../../src/lib/plugins-config.mjs";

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
