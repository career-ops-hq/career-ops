// A claude run through spawnHeadlessCli() retries once on the fallback token
// when the primary hits the usage limit, and runs as before when none is set.
//
// Run (from web/): node --experimental-strip-types --test tests/lib/claude-fallback-spawn.test.mjs

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { spawnHeadlessCli } from "../../src/lib/spawn-cli.mjs";
import { claudeCliArgs } from "../../src/lib/claude-invocation.mjs";
import { capabilitiesFor } from "../../src/lib/worker-capabilities.mjs";

const skip = process.platform === "win32" ? "the fake CLI is a POSIX shebang script" : false;
const dir = mkdtempSync(join(tmpdir(), "claude-fallback-spawn-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// spawnHeadlessCli finds scripts/claude-fallback.mjs from the code root, which
// defaults to the parent of the cwd; test-all runs this suite from the repo root.
process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const fake = join(dir, "claude");
writeFileSync(fake, `#!${process.execPath}
if (process.env.CLAUDE_CODE_OAUTH_TOKEN === "primary-token") { console.log("You've hit your weekly limit \\u00b7 resets 3pm (UTC)"); process.exitCode = 1; }
else console.log("ok:" + process.env.CLAUDE_CODE_OAUTH_TOKEN);
`);
chmodSync(fake, 0o755);

async function run(env) {
  const args = claudeCliArgs({ kind: "evaluate", prompt: "score this" });
  const child = spawnHeadlessCli(fake, args, { cwd: dir, env: { PATH: process.env.PATH, CAREER_OPS_CLAUDE_FALLBACK_STATE: join(dir, `s-${Math.random()}`), CLAUDE_CODE_OAUTH_TOKEN: "primary-token", ...env } }, { cliId: "claude", capabilities: capabilitiesFor("evaluate") });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
  return { code, out: out.trim() };
}

test("limit on the primary retries on the fallback token", { skip }, async () => {
  assert.deepEqual(await run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: "fallback-token" }), { code: 0, out: "ok:fallback-token" });
});

test("no fallback token: the limit passes through untouched", { skip }, async () => {
  const r = await run({});
  assert.equal(r.code, 1);
  assert.match(r.out, /weekly limit/);
});

test("a core without the wrapper script runs claude directly", { skip }, async () => {
  const root = process.env.CAREER_OPS_CODE_ROOT;
  process.env.CAREER_OPS_CODE_ROOT = dir;
  try {
    const r = await run({ CLAUDE_CODE_OAUTH_TOKEN_FALLBACK: "fallback-token" });
    assert.equal(r.code, 1);
    assert.match(r.out, /weekly limit/);
  } finally {
    process.env.CAREER_OPS_CODE_ROOT = root;
  }
});
