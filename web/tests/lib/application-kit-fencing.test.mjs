// /api/application-kit gives Claude an argv the fencing guard accepts (#8917).
//
// The route declares its worker as CAPS.localReadOnly, but it built every
// CLI's argv with the generic `spec.args(prompt)`. For Claude that is
// `["-p", prompt]`: no --strict-mcp-config and no deny list. verifyClaudeArgs
// rightly refuses that, so "Analyze and prepare everything" failed before any
// worker started. The route now gives Claude the localReadOnly tool scope from
// claude-invocation.mjs and leaves every other CLI's argv as it was.
//
// The first two tests check the route's argv builder against the real guard
// and against the real CLI table. The last three run the real POST handler
// with fake `claude` and `gemini` binaries first on PATH, so CLI lookup, the
// oversized-prompt spill, fencing and the spawn are all the shipped code. The
// fake binary records the argv it was started with.
//
// Run:  node --experimental-strip-types --test tests/lib/application-kit-fencing.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const previousCodeRoot = process.env.CAREER_OPS_CODE_ROOT;
process.env.CAREER_OPS_CODE_ROOT = repoRoot;
const { POST, kitCliArgs } = await import("../../src/app/api/application-kit/route.ts");
const { KNOWN } = await import("../../src/lib/clis.ts");
const { verifyClaudeArgs, argValue, TOOL_SCOPES } = await import("../../src/lib/claude-invocation.mjs");
const { fenceArgs } = await import("../../src/lib/cli-fencing.mjs");
const { CAPS } = await import("../../src/lib/worker-capabilities.mjs");
if (previousCodeRoot === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
else process.env.CAREER_OPS_CODE_ROOT = previousCodeRoot;

/** Flags only the Claude argv carries. A non-Claude CLI must receive none of them. */
const CLAUDE_ONLY_FLAGS = ["--strict-mcp-config", "--allowedTools", "--disallowedTools", "--permission-mode"];
const PROMPT = "Create a complete job-application kit. --mcp-config is only text here.";
const claudeSpec = KNOWN.find((spec) => spec.id === "claude");

test("the Claude argv passes the real fencing guard for the route's capabilities", () => {
  const args = kitCliArgs(claudeSpec, PROMPT);
  assert.doesNotThrow(() => verifyClaudeArgs(args, CAPS.localReadOnly));
  // fenceArgs is what spawnHeadlessCli runs. For Claude it certifies the argv and must not rewrite it.
  assert.deepEqual(fenceArgs({ cliId: "claude", capabilities: CAPS.localReadOnly, args }).args, args);

  assert.deepEqual(args.slice(0, 2), ["-p", PROMPT], "the prompt stays right after -p");
  assert.ok(args.includes("--strict-mcp-config"), "a non-writing worker loads no MCP server");
  assert.ok(!args.some((a) => a === "--mcp-config" || a.startsWith("--mcp-config=")), "no MCP config is named");
  assert.equal(argValue(args, "--permission-mode"), "acceptEdits");
  // The scope is the shared one, not a hand-written copy of it.
  assert.equal(argValue(args, "--allowedTools"), TOOL_SCOPES.localReadOnly.allowed);
  assert.equal(argValue(args, "--disallowedTools"), TOOL_SCOPES.localReadOnly.disallowed);
  // The route parses stdout as plain text, so it must not ask for stream-json.
  assert.equal(argValue(args, "--output-format"), "");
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
  return `#!${process.execPath}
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

/** A data root with a fictional CV and profile, fake CLIs first on PATH, and the env restored afterwards. */
function useFixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "co-application-kit-fencing-"));
  const root = path.join(base, "data-root");
  const bin = path.join(base, "bin");
  const recordFile = path.join(base, "argv.json");
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(root, "cv.md"), "# Fictional Candidate\n\nBuilt reliable software.\n");
  fs.writeFileSync(path.join(root, "config", "profile.yml"), "name: Fictional Candidate\n");
  for (const name of ["claude", "gemini"]) {
    fs.writeFileSync(path.join(bin, name), fakeCliSource(recordFile), { mode: 0o755 });
  }

  const previous = {
    CAREER_OPS_ROOT: process.env.CAREER_OPS_ROOT,
    CAREER_OPS_CODE_ROOT: process.env.CAREER_OPS_CODE_ROOT,
    PATH: process.env.PATH,
  };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = repoRoot;
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH || ""}`;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { root, readRecord: () => JSON.parse(fs.readFileSync(recordFile, "utf8")) };
}

const prepare = (cliId, jobDescription) => POST(new Request("http://fixture.invalid/api/application-kit", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ cliId, jobDescription }),
}));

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
  const response = await prepare("gemini", "Platform Engineer at Fixture Co. Build internal tools.");
  const body = await response.json();
  assert.equal(response.status, 200, `the route failed: ${body.error}`);

  const { args } = readRecord();
  const geminiSpec = KNOWN.find((spec) => spec.id === "gemini");
  assert.deepEqual(args, geminiSpec.args(args[1]), "gemini gets exactly its spec argv");
  assert.match(args[1], /Build internal tools\./);
  for (const flag of CLAUDE_ONLY_FLAGS) assert.ok(!args.includes(flag), `gemini received ${flag}`);
});
