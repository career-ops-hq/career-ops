import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { POST: postAuth } = await import("../../src/app/api/clis/auth/route.ts");
const { atomicWrite0600 } = await import("../../src/lib/clis-auth.ts");

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-auth-test-"));
  const prevRoot = process.env.CAREER_OPS_ROOT;
  const prevCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;
  const prevOpenai = process.env.OPENAI_API_KEY;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  try {
    await fn(root);
  } finally {
    if (prevRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = prevRoot;
    if (prevCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
    else process.env.CAREER_OPS_CODE_ROOT = prevCodeRoot;
    if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevAnthropic;
    if (prevOpenai === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenai;
    try {
      chmodSync(root, 0o755);
    } catch {
      /* ignore */
    }
    rmSync(root, { recursive: true, force: true });
  }
}

function postJson(payload) {
  return postAuth(
    new Request("http://fixture.invalid/api/clis/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

test("save-key rejects malformed JSON, unsupported providers, and keys with CR/LF", async () => {
  await withTempRoot(async () => {
    for (const bad of ["null", "[]", '"str"', "{bad"]) {
      assert.equal((await postJson(bad)).status, 400);
    }
    const nl = await postJson({ action: "save-key", provider: "anthropic", apiKey: "sk-ant\nFAKE=1" });
    assert.equal(nl.status, 400);
    const cr = await postJson({ action: "save-key", provider: "openai", apiKey: "sk-open\rFAKE=1" });
    assert.equal(cr.status, 400);
    const badProv = await postJson({ action: "save-key", provider: "unknown", apiKey: "sk-123" });
    assert.equal(badProv.status, 400);
  });
});

test("save-key writes .career-ops.env atomically with 0o600, updates in place, and preserves existing keys", async () => {
  await withTempRoot(async (root) => {
    const envPath = path.join(root, ".career-ops.env");
    writeFileSync(envPath, "OPENAI_API_KEY=old-openai\nOTHER_VAR=keep-me\n", { mode: 0o600 });

    const res = await postJson({
      action: "save-key",
      provider: "anthropic",
      apiKey: "sk-ant-$$test$&value",
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);

    const content = readFileSync(envPath, "utf8");
    assert.match(content, /^OPENAI_API_KEY=old-openai$/m);
    assert.match(content, /^OTHER_VAR=keep-me$/m);
    assert.match(content, /^ANTHROPIC_API_KEY=sk-ant-\$\$test\$&value$/m);
    if (process.platform !== "win32") {
      assert.equal(statSync(envPath).mode & 0o777, 0o600);
    }

    const res2 = await postJson({
      action: "save-key",
      provider: "openai",
      apiKey: "sk-new-openai",
    });
    assert.equal(res2.status, 200);
    const updated = readFileSync(envPath, "utf8");
    assert.match(updated, /^OPENAI_API_KEY=sk-new-openai$/m);
    assert.doesNotMatch(updated, /old-openai/);
  });
});

test("save-key keeps existing .career-ops.env intact on a failed write", async () => {
  await withTempRoot(async (root) => {
    const envPath = path.join(root, ".career-ops.env");
    const original = "OPENAI_API_KEY=original-secret\n";
    writeFileSync(envPath, original, { mode: 0o600 });

    assert.throws(
      () =>
        atomicWrite0600(envPath, "OPENAI_API_KEY=new-secret\n", {
          renameSync: () => {
            throw new Error("simulated rename failure");
          },
        }),
      /simulated rename failure/,
    );

    assert.equal(readFileSync(envPath, "utf8"), original);
    assert.deepEqual(readdirSync(root), [".career-ops.env"]);
  });
});
