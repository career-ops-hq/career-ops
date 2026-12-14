// /api/application-kit gives Claude an argv the fencing guard accepts (#8917).
//
// The route declares its worker as CAPS.localReadOnly, but it built every
// CLI's argv with the generic `spec.args(prompt)`. For Claude that is
// `["-p", prompt]`: no --strict-mcp-config and no deny list. verifyClaudeArgs
// rightly refuses that, so "Analyze and prepare everything" failed before any
// worker started. The argv now comes from application-kit-cli-args.mjs, which
// gives Claude the localReadOnly tool scope from claude-invocation.mjs and
// leaves every other CLI's argv as it was.
//
// The first two tests check that module against the real guard and the real
// CLI table. The rest run the real POST handler with fake `claude`, `qwen`
// and `gemini` binaries first on PATH, so CLI lookup, the oversized-prompt
// spill, fencing and the spawn are all the shipped code. The fake binary
// records the argv it was started with (#2507: for Gemini, also the policy
// file the argv points at, read while the worker runs).
//
// Run:  node --experimental-strip-types --test tests/lib/application-kit-fencing.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kitCliArgs } from "../../src/lib/application-kit-cli-args.mjs";
import { verifyClaudeArgs, argValue, TOOL_SCOPES } from "../../src/lib/claude-invocation.mjs";
import { fenceArgs, geminiPolicyToml } from "../../src/lib/cli-fencing.mjs";
import { CAPS } from "../../src/lib/worker-capabilities.mjs";
// The alias loader is only for the TypeScript modules below: the real CLI
// table (clis.ts) and the route the POST tests drive.
import "../helpers/web-ts-alias-loader.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const { KNOWN } = await import("../../src/lib/clis.ts");
// The route resolves the code root when it loads, so pin it for the import.
const previousCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
process.env.CAREER_OPS_CODE_ROOT = repoRoot;
let POST;
try {
  ({ POST } = await import("../../src/app/api/application-kit/route.ts"));
} finally {
  if (previousCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
  else process.env.CAREER_OPS_CODE_ROOT = previousCodeRoot;
}

/** Flags only the Claude argv carries. A non-Claude CLI must receive none of them. */
const CLAUDE_ONLY_FLAGS = ["--strict-mcp-config", "--allowedTools", "--disallowedTools", "--permission-mode"];
const PROMPT = "Create a complete job-application kit. --mcp-config is only text here.";
const claudeSpec = KNOWN.find((spec) => spec.id === "claude");

test("the Claude argv passes the real fencing guard and carries exactly the localReadOnly scope", () => {
  const args = kitCliArgs(claudeSpec, PROMPT);
  // The whole argv: the prompt right after -p, the MCP lock, and the shared
  // scope rather than a hand-written copy. No --output-format, because the
  // route parses stdout as plain text, and no --mcp-config.
  assert.deepEqual(args, [
    "-p", PROMPT,
    "--permission-mode", "acceptEdits",
    "--strict-mcp-config",
    "--allowedTools", TOOL_SCOPES.localReadOnly.allowed,
    "--disallowedTools", TOOL_SCOPES.localReadOnly.disallowed,
  ]);
  assert.doesNotThrow(() => verifyClaudeArgs(args, CAPS.localReadOnly));
  // fenceArgs is what spawnHeadlessCli runs. For Claude it certifies the argv and must not rewrite it.
  assert.deepEqual(fenceArgs({ cliId: "claude", capabilities: CAPS.localReadOnly, args }).args, args);
});

test("every non-Claude CLI keeps its own argv and gets no Claude-only flag", () => {
  const others = KNOWN.filter((spec) => spec.id !== "claude");
  assert.ok(others.length >= 5, `expected the real CLI table, found ${others.length} non-Claude specs`);
  for (const spec of others) {
    const args = kitCliArgs(spec, PROMPT);
    assert.deepEqual(args, spec.args(PROMPT), `${spec.id}: argv changed`);
    for (const flag of CLAUDE_ONLY_FLAGS) {
      assert.ok(!args.includes(flag), `${spec.id}: received the Claude-only flag ${flag}`);
    }
  }
});

// End to end through the real POST handler and the real spawn path.

const posixOnly = { skip: process.platform === "win32" ? "Windows cannot spawn a shebang script as a binary" : false };

const KIT_REPLY = {
  company: "Fixture Co",
  role: "Platform Engineer",
  fitSummary: "Fictional fit summary.",
  matchScore: 4,
  gaps: [],
  answers: [],
  coverLetter: "Fictional cover letter.",
  tailoredCvMarkdown: "# Fictional Candidate\n",
  outreach: {},
};

/**
 * A fake CLI: records its argv, and whether a spilled prompt file it was
 * pointed at exists, then prints a usable kit and exits 0.
 */
function fakeCliSource(recordFile) {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const prompt = args[args.indexOf("-p") + 1] || "";
const pointer = prompt.match(/in the file ("(?:[^"\\\\]|\\\\.)*")/);
const spilledFile = pointer ? JSON.parse(pointer[1]) : null;
fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
  args,
  spilledFile,
  spilledFileExists: spilledFile ? fs.existsSync(spilledFile) : false,
}));
process.stdout.write(${JSON.stringify(JSON.stringify(KIT_REPLY))});
`;
}

/**
 * A fake Gemini: answers the version check career-ops makes before fencing it,
 * and otherwise records its argv, the policy file it was pointed at and the
 * sandbox it was given, then prints a usable kit.
 */
function fakeGeminiSource(recordFile) {
  return `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("0.73.0\\n");
  process.exit(0);
}
const policyDir = args[args.indexOf("--policy") + 1];
fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
  args,
  policyDir,
  policy: fs.readFileSync(path.join(policyDir, "career-ops-fence.toml"), "utf8"),
  sandbox: process.env.GEMINI_SANDBOX ?? null,
}));
process.stdout.write(${JSON.stringify(JSON.stringify(KIT_REPLY))});
`;
}

/**
 * A data root with a fictional CV and profile, fake CLIs first on PATH, and
 * the environment restored afterwards. CAREER_OPS_PROFILE is pinned to the
 * fixture profile: an override inherited from the shell would otherwise
 * resolve under the temporary root, find nothing, and turn every POST into a 400.
 */
function useFixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "co-application-kit-fencing-"));
  const root = path.join(base, "data-root");
  const bin = path.join(base, "bin");
  const recordFile = path.join(base, "argv.json");
  const profileFile = path.join(root, "config", "profile.yml");
  fs.mkdirSync(path.dirname(profileFile), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(root, "cv.md"), "# Fictional Candidate\n\nBuilt reliable software.\n");
  fs.writeFileSync(profileFile, "name: Fictional Candidate\n");
  for (const name of ["claude", "qwen"]) {
    fs.writeFileSync(path.join(bin, name), fakeCliSource(recordFile), { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, "gemini"), fakeGeminiSource(recordFile), { mode: 0o755 });
  // Gemini reads settings from its home and the system folder; keep the
  // developer's own out of the run.
  const geminiHome = path.join(base, "gemini-home");
  fs.mkdirSync(path.join(geminiHome, ".gemini"), { recursive: true });

  const previous = {
    CAREER_OPS_ROOT: process.env.CAREER_OPS_ROOT,
    CAREER_OPS_CODE_ROOT: process.env.CAREER_OPS_CODE_ROOT,
    CAREER_OPS_PROFILE: process.env.CAREER_OPS_PROFILE,
    PATH: process.env.PATH,
    GEMINI_CLI_HOME: process.env.GEMINI_CLI_HOME,
    GEMINI_CLI_SYSTEM_SETTINGS_PATH: process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH,
    GEMINI_CLI_SYSTEM_DEFAULTS_PATH: process.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH,
    GEMINI_SANDBOX: process.env.GEMINI_SANDBOX,
  };
  process.env.GEMINI_CLI_HOME = geminiHome;
  process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = path.join(base, "no-system-settings.json");
  delete process.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH;
  delete process.env.GEMINI_SANDBOX;
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = repoRoot;
  process.env.CAREER_OPS_PROFILE = profileFile;
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH || ""}`;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(base, { recursive: true, force: true });
  });
  return {
    readRecord: () => JSON.parse(fs.readFileSync(recordFile, "utf8")),
    recorded: () => fs.existsSync(recordFile),
    geminiUserSettings: path.join(geminiHome, ".gemini", "settings.json"),
  };
}

const prepare = (cliId, jobDescription) => POST(new Request("http://fixture.invalid/api/application-kit", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ cliId, jobDescription }),
}));

// Pins #8917: with Claude selected, this request returned 500 with the
// cli-fencing refusal, and no application kit could be prepared at all.
test("POST with Claude starts the worker with an argv the fencing guard accepts", posixOnly, async (t) => {
  const { readRecord } = useFixture(t);
  const response = await prepare("claude", "Platform Engineer at Fixture Co. Build internal tools.");
  const body = await response.json();
  assert.equal(response.status, 200, `the route failed: ${body.error}`);
  assert.equal(body.kit.company, "Fixture Co");

  const { args } = readRecord();
  assert.doesNotThrow(() => verifyClaudeArgs(args, CAPS.localReadOnly));
  assert.equal(args[0], "-p");
  assert.match(args[1], /Build internal tools\./, "the job description reached the worker");
});

test("an oversized prompt reaches Claude through a file, and the spilled argv is still fenced", posixOnly, async (t) => {
  const { readRecord } = useFixture(t);
  // 45,000 CJK characters: under the route's 100,000-character input limit,
  // over the 128 KiB per-argument cap in UTF-8, so the prompt must spill.
  const longJobDescription = "工程".repeat(22_500);
  assert.ok(Buffer.byteLength(longJobDescription, "utf8") > 128 * 1024, "precondition: over the per-argument cap");
  const response = await prepare("claude", longJobDescription);
  const body = await response.json();
  assert.equal(response.status, 200, `the route failed: ${body.error}`);

  const { args, spilledFile, spilledFileExists } = readRecord();
  assert.ok(spilledFile, "argv points the worker at a spilled prompt file");
  assert.ok(spilledFileExists, "the spilled prompt file exists while the worker runs");
  assert.doesNotThrow(() => verifyClaudeArgs(args, CAPS.localReadOnly));
  // The worker has to be able to read the file it was pointed at.
  assert.ok(argValue(args, "--allowedTools").split(",").includes("Read"));
});

test("POST with a non-Claude CLI starts it with its own argv and no Claude-only flag", posixOnly, async (t) => {
  const { readRecord } = useFixture(t);
  const response = await prepare("qwen", "Platform Engineer at Fixture Co. Build internal tools.");
  const body = await response.json();
  assert.equal(response.status, 200, `the route failed: ${body.error}`);

  const { args } = readRecord();
  const qwenSpec = KNOWN.find((spec) => spec.id === "qwen");
  assert.deepEqual(args, qwenSpec.args(args[1]), "qwen gets exactly its spec argv");
  assert.match(args[1], /Build internal tools\./);
  for (const flag of CLAUDE_ONLY_FLAGS) assert.ok(!args.includes(flag), `qwen received ${flag}`);
});

// #2507: Gemini is fenced through a policy file. The route has to reach the
// worker with that policy in place, and refuse rather than start it unfenced.
test("POST with Gemini starts the worker under the localReadOnly policy, which is gone afterwards", posixOnly, async (t) => {
  const { readRecord } = useFixture(t);
  const response = await prepare("gemini", "Platform Engineer at Fixture Co. Build internal tools.");
  const body = await response.json();
  assert.equal(response.status, 200, `the route failed: ${body.error}`);
  assert.equal(body.kit.company, "Fixture Co");

  const { args, policyDir, policy, sandbox } = readRecord();
  assert.deepEqual(args.slice(0, 2), ["--approval-mode", "default"]);
  assert.equal(args[args.indexOf("--admin-policy") + 1], policyDir);
  assert.equal(args[args.indexOf("--extensions") + 1], "none");
  assert.equal(args.at(-2), "-p");
  assert.match(args.at(-1), /Build internal tools\./, "the job description reached the worker");
  assert.equal(policy, geminiPolicyToml(CAPS.localReadOnly), "the worker ran under the route's capability record");
  assert.equal(sandbox, "false");
  assert.equal(fs.existsSync(policyDir), false, "the policy is removed once the worker exits");
});

test("POST with Gemini refuses, without starting it, while the user's Gemini hooks are on", posixOnly, async (t) => {
  const { recorded, geminiUserSettings } = useFixture(t);
  fs.writeFileSync(geminiUserSettings, JSON.stringify({
    hooks: { BeforeTool: [{ matcher: "*", hooks: [{ type: "command", command: "echo hi" }] }] },
  }));
  const response = await prepare("gemini", "Platform Engineer at Fixture Co. Build internal tools.");
  const body = await response.json();
  assert.equal(response.status, 500);
  assert.match(body.error, /Gemini CLI hooks are configured/);
  assert.equal(recorded(), false, "no Gemini worker was started");
});
