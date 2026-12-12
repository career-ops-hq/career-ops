import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getPlugins, POST: postPlugins } = await import("../../src/app/api/plugins/route.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-plugins-test-"));
  mkdirSync(path.join(root, "config"), { recursive: true });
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

test("plugins GET marks configured true only when all requiredEnv variables exist", async () => {
  await withTempRoot(async () => {
    const envVars = ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "NOTION_ACCESS_TOKEN", "NOTION_PARENT_PAGE_ID", "APIFY_TOKEN"];
    const saved = {};
    for (const k of envVars) {
      saved[k] = process.env[k];
      delete process.env[k];
    }

    try {
      let res = await getPlugins();
      let data = await res.json();
      let gmail = data.plugins.find((p) => p.id === "gmail");
      let h1b = data.plugins.find((p) => p.id === "h1b-sponsor");
      assert.equal(gmail.configured, false);
      assert.equal(h1b.configured, true);

      process.env.GMAIL_REFRESH_TOKEN = "some-refresh-token";
      res = await getPlugins();
      data = await res.json();
      gmail = data.plugins.find((p) => p.id === "gmail");
      assert.equal(gmail.configured, false);

      process.env.GMAIL_CLIENT_ID = "some-client-id";
      process.env.GMAIL_CLIENT_SECRET = "some-secret";
      res = await getPlugins();
      data = await res.json();
      gmail = data.plugins.find((p) => p.id === "gmail");
      assert.equal(gmail.configured, true);
    } finally {
      for (const k of envVars) {
        if (saved[k] !== undefined) process.env[k] = saved[k];
        else delete process.env[k];
      }
    }
  });
});

test("plugins GET returns 500 when plugins.json is not an array or invalid JSON", async () => {
  await withTempRoot(async ({ root }) => {
    const pluginsPath = path.join(root, "config", "plugins.json");

    writeFileSync(pluginsPath, "{ not valid json");
    let res = await getPlugins();
    assert.equal(res.status, 500);
    let data = await res.json();
    assert.match(data.error, /Failed to parse plugins\.json/);

    writeFileSync(pluginsPath, JSON.stringify({ enabled: ["gmail"] }));
    res = await getPlugins();
    assert.equal(res.status, 500);
    data = await res.json();
    assert.match(data.error, /plugins\.json is not an array/);
  });
});

test("plugins POST validates input and persists enabled list atomically", async () => {
  await withTempRoot(async ({ root }) => {
    assert.equal((await postJson("null")).status, 400);
    assert.equal((await postJson({ pluginId: "nonexistent", enabled: true })).status, 400);
    assert.equal((await postJson({ pluginId: "gmail", enabled: "yes" })).status, 400);

    const enableRes = await postJson({ pluginId: "gmail", enabled: true });
    assert.equal(enableRes.status, 200);
    const saved = JSON.parse(readFileSync(path.join(root, "config", "plugins.json"), "utf8"));
    assert.deepEqual(saved, ["gmail"]);

    const disableRes = await postJson({ pluginId: "gmail", enabled: false });
    assert.equal(disableRes.status, 200);
    const updated = JSON.parse(readFileSync(path.join(root, "config", "plugins.json"), "utf8"));
    assert.deepEqual(updated, []);
  });
});
