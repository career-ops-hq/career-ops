import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { GET: getAuth, POST: postAuth } = await import("../../src/app/api/clis/auth/route.ts");
const { atomicWrite0600 } = await import("../../src/lib/clis-auth.mjs");
const { parseEnvFile } = await import("../../src/lib/saved-provider-env.mjs");
const { spawnHeadlessCli } = await import("../../src/lib/spawn-cli.mjs");
const { claudeCliArgs } = await import("../../src/lib/claude-invocation.mjs");
const { CAPS } = await import("../../src/lib/worker-capabilities.mjs");

const ENV_KEYS = [
  "CAREER_OPS_ROOT",
  "CAREER_OPS_CODE_ROOT",
  "PATH",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
];

async function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-auth-test-"));
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  try {
    await fn(root);
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    try {
      chmodSync(root, 0o755);
    } catch {
      /* ignore */
    }
    rmSync(root, { recursive: true, force: true });
  }
}

function createFakeCli(binDir, name, scriptBody) {
  const jsPath = path.join(binDir, `fake-${name}.mjs`);
  writeFileSync(jsPath, scriptBody);
  if (process.platform === "win32") {
    writeFileSync(path.join(binDir, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`);
    writeFileSync(path.join(binDir, `${name}.ps1`), `& "$basedir/fake-${name}.mjs" $args\r\n`);
  } else {
    const binPath = path.join(binDir, name);
    writeFileSync(binPath, `#!${process.execPath}\n${scriptBody}`);
    chmodSync(binPath, 0o755);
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

test("GET /api/clis/auth reads env status safely without exposing secrets or starting CLIs", async () => {
  await withTempRoot(async (root) => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    writeFileSync(
      path.join(root, ".career-ops.env"),
      '# comment\nOPENAI_API_KEY="sk-test-secret"\nEMPTY_KEY=\n',
      { mode: 0o600 },
    );

    const res = await getAuth();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.authenticated, true);
    assert.equal(data.providers.openai, true);
    assert.equal(data.providers.anthropic, false);
    assert.equal(JSON.stringify(data).includes("sk-test-secret"), false);
    assert.equal(Array.isArray(data.clis), true);
  });
});

test("save-key rejects malformed JSON, prototype keys, unsupported providers, and keys with CR/LF", async () => {
  await withTempRoot(async () => {
    for (const bad of ["null", "[]", '"str"', "{bad"]) {
      assert.equal((await postJson(bad)).status, 400);
    }
    const nl = await postJson({ action: "save-key", provider: "anthropic", apiKey: "sk-ant\nFAKE=1" });
    assert.equal(nl.status, 400);
    const cr = await postJson({ action: "save-key", provider: "openai", apiKey: "sk-open\rFAKE=1" });
    assert.equal(cr.status, 400);
    for (const badProv of ["unknown", "__proto__", "constructor", "toString"]) {
      const res = await postJson({ action: "save-key", provider: badProv, apiKey: "sk-123" });
      assert.equal(res.status, 400, badProv);
    }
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

test("POST cliId launches claude auth login via spawnDetachedCli, handles Codex URL-only, rejects Gemini, and fails on spawn error", async () => {
  await withTempRoot(async (root) => {
    const binDir = path.join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH || ""}`;

    const argvLog = path.join(root, "claude-argv.json");
    createFakeCli(
      binDir,
      "claude",
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)));\n`,
    );
    createFakeCli(binDir, "codex", "process.exit(0);\n");
    createFakeCli(binDir, "gemini", "process.exit(0);\n");

    const claudeRes = await postJson({ cliId: "claude" });
    assert.equal(claudeRes.status, 200);
    const claudeBody = await claudeRes.json();
    assert.equal(claudeBody.ok, true);
    assert.equal(claudeBody.loginUrl, "https://claude.ai/login");

    // Wait briefly for child process to write argv log after spawn event.
    for (let i = 0; i < 40; i++) {
      try {
        const recorded = JSON.parse(readFileSync(argvLog, "utf8"));
        assert.deepEqual(recorded, ["auth", "login"]);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    assert.deepEqual(JSON.parse(readFileSync(argvLog, "utf8")), ["auth", "login"]);

    const codexRes = await postJson({ cliId: "codex" });
    assert.equal(codexRes.status, 200);
    const codexBody = await codexRes.json();
    assert.equal(codexBody.ok, true);
    assert.equal(codexBody.loginUrl, "https://platform.openai.com/api-keys");

    const geminiRes = await postJson({ cliId: "gemini" });
    assert.equal(geminiRes.status, 400);
    const geminiBody = await geminiRes.json();
    assert.equal(geminiBody.ok, false);
    assert.equal(geminiBody.unsupported, true);

    // Replace claude with an unspawnable binary / unresolved shim to verify startup failure surfaces as 500.
    if (process.platform === "win32") {
      rmSync(path.join(binDir, "claude.ps1"));
    } else {
      const binPath = path.join(binDir, "claude");
      writeFileSync(binPath, "#!/nonexistent-career-ops-interpreter\n");
      chmodSync(binPath, 0o755);
    }
    const failRes = await postJson({ cliId: "claude" });
    assert.equal(failRes.status, 500);
    const failBody = await failRes.json();
    assert.ok(failBody.error);
  });
});

test("GET /api/clis/auth keeps installed CLI separate from authenticated status when no provider key exists", async () => {
  await withTempRoot(async (root) => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    const binDir = path.join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    process.env.PATH = binDir;
    createFakeCli(binDir, "claude", "process.exit(0);\n");

    const res = await getAuth();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.authenticated, false);
    assert.equal(data.hasInstalledCli, true);
    const claudeEntry = data.clis.find((c) => c.id === "claude");
    assert.equal(claudeEntry?.installed, true);
  });
});

test("spawnHeadlessCli loads saved provider keys from .career-ops.env when process.env lacks them", async () => {
  await withTempRoot(async (root) => {
    delete process.env.ANTHROPIC_API_KEY;

    const saveRes = await postJson({
      action: "save-key",
      provider: "anthropic",
      apiKey: "sk-ant-persisted-123",
    });
    assert.equal(saveRes.status, 200);

    // Simulate dashboard restart by clearing the in-memory env var.
    delete process.env.ANTHROPIC_API_KEY;

    const binDir = path.join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    createFakeCli(binDir, "claude", "process.stdout.write(process.env.ANTHROPIC_API_KEY || '');\n");
    const claudeBin = process.platform === "win32" ? path.join(binDir, "claude.cmd") : path.join(binDir, "claude");

    let stdout = "";
    const child = spawnHeadlessCli(
      claudeBin,
      claudeCliArgs({ kind: "pdf", prompt: "PROMPT" }),
      { cwd: root, env: { ...process.env } },
      { cliId: "claude", capabilities: CAPS.localReadOnly },
    );
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(code, 0);
    assert.equal(stdout, "sk-ant-persisted-123");
  });
});

test("save-key replaces whitespace-padded and duplicate assignments cleanly", async () => {
  await withTempRoot(async (root) => {
    const envPath = path.join(root, ".career-ops.env");
    writeFileSync(
      envPath,
      "OPENAI_API_KEY=old\n OPENAI_API_KEY =stale-spaced\nOTHER_VAR=1\nOPENAI_API_KEY=tail-dup\n",
      { mode: 0o600 },
    );

    const res = await postJson({
      action: "save-key",
      provider: "openai",
      apiKey: "sk-clean-final",
    });
    assert.equal(res.status, 200);
    const updated = readFileSync(envPath, "utf8");
    assert.equal(parseEnvFile(updated).OPENAI_API_KEY, "sk-clean-final");
    assert.equal(updated.match(/OPENAI_API_KEY/g)?.length, 1);
    assert.match(updated, /^OTHER_VAR=1$/m);
  });
});

test("withSavedProviderEnv resolves data root rather than child cwd workspace", async () => {
  const { withSavedProviderEnv } = await import("../../src/lib/saved-provider-env.mjs");
  const codeRoot = mkdtempSync(path.join(tmpdir(), "co-code-rel-"));
  const tempCwd = mkdtempSync(path.join(tmpdir(), "co-explore-cwd-"));
  try {
    const relRoot = path.join(codeRoot, "rel-data");
    mkdirSync(relRoot, { recursive: true });
    writeFileSync(path.join(relRoot, ".career-ops.env"), "OPENAI_API_KEY=sk-rel-123\n");
    const resolved = withSavedProviderEnv({
      cwd: tempCwd,
      env: { CAREER_OPS_CODE_ROOT: codeRoot, CAREER_OPS_ROOT: "rel-data" },
    });
    assert.equal(resolved.cwd, tempCwd);
    assert.equal(resolved.env.OPENAI_API_KEY, "sk-rel-123");
  } finally {
    rmSync(codeRoot, { recursive: true, force: true });
    rmSync(tempCwd, { recursive: true, force: true });
  }
});
