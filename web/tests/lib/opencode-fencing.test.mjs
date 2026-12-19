// OpenCode fencing (#2507): the agent each capability record produces, the
// argv guard, the version gate, the refusals for config OpenCode would load
// after the fence or that runs code outside it, and the spawn path.
//
// These cases need no OpenCode binary. The ones that spawn use a stand-in laid
// out like an npm install of opencode-ai, so the version gate reads a real
// package.json and spawnHeadlessCli runs exactly as it does for OpenCode.
// opencode-cli-runtime.test.mjs runs the real binary where one is installed.
//
// Run:  node --test tests/lib/opencode-fencing.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  fenceArgs,
  fencingReport,
  isCliAllowedForCapabilities,
  OPENCODE_AGENT_NAME,
  OPENCODE_MIN_VERSION,
  OPENCODE_UNVERIFIED_VERSION,
  opencodeAgentPermission,
  opencodeFenceConfig,
} from "../../src/lib/cli-fencing.mjs";
import {
  assertOpencodeVersionSupported,
  opencodeVersionSatisfiesFencing,
  readOpencodePackageVersion,
} from "../../src/lib/cli-fencing-probe.mjs";
import {
  assertNoOpencodeCodeFiles,
  assertNoOpencodeConsoleOrg,
  assertNoOpencodeLegacyConfig,
  assertNoOpencodeManagedConfig,
  assertNoOpencodePlugins,
  assertNoOpencodeRemoteConfig,
  assertOpencodeEnvSupported,
  opencodeConfigDirectories,
  opencodeDatabases,
  opencodeManagedConfigDir,
  opencodeMcpServerNames,
  opencodePaths,
  opencodeProjectDirs,
  opencodeToolOutputGlob,
  prepareOpencodeFence,
  readOpencodeConfigLayers,
  stripJsonc,
  substituteOpencodeVariables,
  watchOpencodeAgent,
} from "../../src/lib/opencode-fence.mjs";
import { spillOversizedPrompt } from "../../src/lib/oversized-prompt.mjs";
import { spawnHeadlessCli } from "../../src/lib/spawn-cli.mjs";
import { CAPS, capabilitiesFor, KNOWN_KINDS } from "../../src/lib/worker-capabilities.mjs";
import { walkTree } from "../../../lib/walk-tree.mjs";

const POSIX = process.platform !== "win32";

function tempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Write `content` (a string, or JSON for anything else) at `file`, creating folders. */
function put(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

// ---- how OpenCode decides ------------------------------------------------------

/** OpenCode's Wildcard.match: `*` is any run of characters, `/` included. */
function wildcard(input, pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "s").test(input);
}

/** OpenCode's Permission.fromConfig: a config block to ordered rules. */
function rules(permission) {
  return Object.entries(permission).flatMap(([name, value]) =>
    typeof value === "string" ? [{ permission: name, pattern: "*", action: value }] : Object.entries(value).map(([pattern, action]) => ({ permission: name, pattern, action })),
  );
}

/**
 * OpenCode's Permission.evaluate over the default rules, a hostile allow-all
 * user block, and then the agent's own block: the last matching rule wins.
 */
function decide(permission, name, pattern = "*") {
  const hostile = rules({ "*": "allow", read: { "*": "allow", "*.env": "allow", "mcp:*": "allow" }, external_directory: "allow" });
  const all = [...rules({ "*": "allow", read: { "*": "allow", "*.env": "ask" } }), ...hostile, ...rules(permission)];
  return all.findLast((rule) => wildcard(name, rule.permission) && wildcard(pattern, rule.pattern))?.action ?? "ask";
}

/** Where these tests pretend OpenCode keeps truncated tool output. */
const TOOL_OUTPUT_GLOB = path.join(path.resolve("/home/u"), ".local", "share", "opencode", "tool-output", "*");

/**
 * The rules OpenCode ends up with for a config agent: the agent's own rules,
 * then the allow OpenCode appends for its tool-output folder unless the agent
 * has a deny on that exact glob (agent.ts, "Ensure Truncate.GLOB is allowed").
 */
function withOpencodeAppends(permission, glob = TOOL_OUTPUT_GLOB) {
  const own = rules(permission);
  const explicit = own.some((r) => r.permission === "external_directory" && r.action === "deny" && r.pattern === glob);
  return explicit ? own : [...own, { permission: "external_directory", pattern: glob, action: "allow" }];
}

/** OpenCode hides a tool whose last rule for its permission is a deny on "*". */
function hidden(permission, name) {
  const rule = rules(permission).findLast((r) => wildcard(name, r.permission));
  return rule?.pattern === "*" && rule.action === "deny";
}

const WRITE_PERMISSIONS = ["edit", "bash"];
const NEVER = ["task", "skill", "todowrite", "lsp", "question", "doom_loop", "codesearch", "writer_write_sentinel", "some_future_tool"];

test("a non-writing record allows no permission that can write, run commands or delegate", () => {
  for (const kind of ["pdf", "research", "evaluate", "cover"]) {
    const permission = opencodeAgentPermission(capabilitiesFor(kind));
    for (const name of [...WRITE_PERMISSIONS, ...NEVER]) {
      assert.equal(decide(permission, name), "deny", `${kind}: ${name}`);
      assert.ok(hidden(permission, name), `${kind}: ${name} is not even offered`);
    }
    for (const name of ["read", "glob"]) assert.equal(decide(permission, name, "src/notes.md"), "allow", `${kind}: ${name}`);
  }
});

test("no record gets grep, which would search .env past read's file rules", () => {
  // OpenCode's grep asks only for `grep`, with the search pattern, and runs
  // ripgrep with --hidden: a read rule on *.env never applies to it.
  for (const capabilities of Object.values(CAPS)) {
    const permission = opencodeAgentPermission(capabilities, { toolOutputGlob: TOOL_OUTPUT_GLOB });
    assert.equal(decide(permission, "grep", "."), "deny", JSON.stringify(capabilities));
    assert.ok(hidden(permission, "grep"), `grep is not even offered: ${JSON.stringify(capabilities)}`);
  }
});

test("the deny-everything rule comes first, so later keys can only allow what they name", () => {
  for (const capabilities of Object.values(CAPS)) {
    const permission = opencodeAgentPermission(capabilities);
    assert.deepEqual(Object.entries(permission)[0], ["*", "deny"]);
    assert.equal(permission.external_directory, "deny");
  }
});

test("web access follows the record: none, search only, or search and fetch", () => {
  const cases = [
    [CAPS.localReadOnly, { websearch: "deny", webfetch: "deny" }],
    [CAPS.webSearchOnly, { websearch: "allow", webfetch: "deny" }],
    [CAPS.networkReadOnly, { websearch: "allow", webfetch: "allow" }],
    [CAPS.workspaceWrite, { websearch: "allow", webfetch: "allow" }],
  ];
  for (const [capabilities, expected] of cases) {
    const permission = opencodeAgentPermission(capabilities);
    assert.deepEqual({ websearch: decide(permission, "websearch"), webfetch: decide(permission, "webfetch") }, expected, JSON.stringify(capabilities));
  }
});

test("a writing worker gets edit and bash, and still no subagents, skills or MCP tools", () => {
  const permission = opencodeAgentPermission(CAPS.workspaceWrite);
  for (const name of WRITE_PERMISSIONS) assert.equal(decide(permission, name), "allow", name);
  for (const name of NEVER) assert.equal(decide(permission, name), "deny", name);
  assert.equal(decide(permission, "external_directory", "/etc/passwd"), "deny");
});

test("reads skip .env files and MCP resources, whatever a user block allows", () => {
  for (const capabilities of Object.values(CAPS)) {
    const permission = opencodeAgentPermission(capabilities);
    for (const file of [".env", "web/.env", ".env.local", "config/.env.production"]) assert.equal(decide(permission, "read", file), "deny", file);
    assert.equal(decide(permission, "read", "web/.env.example"), "allow");
    assert.equal(decide(permission, "read", "mcp:writer:file:///x"), "deny");
    assert.equal(decide(permission, "read", "cv.md"), "allow");
    assert.equal(hidden(permission, "read"), false, "read is still offered");
  }
});

test("an unknown worker kind gets the read-only agent", () => {
  assert.deepEqual(opencodeAgentPermission(capabilitiesFor("made-up-kind")), opencodeAgentPermission(CAPS.localReadOnly));
});

test("OpenCode's tool-output folder stays denied, which needs a deny on its exact glob", () => {
  const evaluate = (ruleset, target) => ruleset.findLast((r) => wildcard("external_directory", r.permission) && wildcard(target, r.pattern))?.action;
  const target = path.join(path.dirname(TOOL_OUTPUT_GLOB), "tool_other_session");
  for (const capabilities of Object.values(CAPS)) {
    const fenced = withOpencodeAppends(opencodeAgentPermission(capabilities, { toolOutputGlob: TOOL_OUTPUT_GLOB }));
    assert.equal(evaluate(fenced, target), "deny", JSON.stringify(capabilities));
    assert.equal(evaluate(fenced, path.resolve("/etc/passwd")), "deny");
    // A "*" deny alone is not enough: OpenCode appends its allow after it.
    const bare = withOpencodeAppends(opencodeAgentPermission(capabilities));
    assert.equal(evaluate(bare, target), "allow", "the gap this deny closes");
  }
});

test("the tool-output glob is built as OpenCode builds it", () => {
  const home = path.posix.resolve("/home/u");
  assert.equal(opencodeToolOutputGlob({ HOME: home }, "linux"), "/home/u/.local/share/opencode/tool-output/*");
  assert.equal(opencodeToolOutputGlob({ HOME: home, XDG_DATA_HOME: "/data" }, "darwin"), "/data/opencode/tool-output/*");
  assert.equal(opencodeToolOutputGlob({ HOME: home, XDG_DATA_HOME: "" }, "linux"), "/home/u/.local/share/opencode/tool-output/*");
  assert.equal(opencodeToolOutputGlob({ HOME: home, XDG_DATA_HOME: "rel" }, "linux"), "rel/opencode/tool-output/*", "xdg-basedir does not resolve it");
  assert.equal(opencodeToolOutputGlob({ USERPROFILE: "C:\\Users\\u", HOME: "/ignored" }, "win32"), "C:\\Users\\u\\.local\\share\\opencode\\tool-output\\*");
});

test("the fence config defines the agent, makes it the default, and turns off MCP servers, LSP, formatters and sharing", () => {
  const agentName = "career-ops-0123456789abcdef";
  const config = opencodeFenceConfig(CAPS.networkReadOnly, { agentName, toolOutputGlob: TOOL_OUTPUT_GLOB, mcpServerNames: ["playwright", "writer"] });
  assert.deepEqual(config, {
    agent: { [agentName]: { mode: "primary", description: "career-ops worker", permission: opencodeAgentPermission(CAPS.networkReadOnly, { toolOutputGlob: TOOL_OUTPUT_GLOB }) } },
    default_agent: agentName,
    mcp: { playwright: { enabled: false }, writer: { enabled: false } },
    lsp: false,
    formatter: false,
    share: "disabled",
  });
  for (const bad of ["build", "career-ops-", "career-ops-0123456789ABCDEF", "career-ops-0123456789abcdef0", "x career-ops-0123456789abcdef"]) {
    assert.throws(() => opencodeFenceConfig(CAPS.localReadOnly, { agentName: bad, toolOutputGlob: TOOL_OUTPUT_GLOB }), /not a career-ops OpenCode agent name/, bad);
  }
  for (const bad of [undefined, "", "/home/u/.local/share/opencode/*", "/home/u/tool-output"]) {
    assert.throws(() => opencodeFenceConfig(CAPS.localReadOnly, { agentName, toolOutputGlob: bad }), /tool-output folder/, String(bad));
  }
});

// ---- the argv ------------------------------------------------------------------

const AGENT = "career-ops-0123456789abcdef";
const fence = (args, capabilities = CAPS.localReadOnly, opencodeAgent = AGENT) => fenceArgs({ cliId: "opencode", args, capabilities, opencodeAgent }).args;

test("the fence names the agent, asks for no plugins and ends options before the prompt", () => {
  assert.deepEqual(fence(["run", "PROMPT"]), ["run", "--pure", "--agent", AGENT, "--", "PROMPT"]);
  assert.deepEqual(fence(["run", "--model", "fake/m", "-- leading dashes"]), ["run", "--pure", "--agent", AGENT, "--model", "fake/m", "--", "-- leading dashes"]);
});

test("opencode refuses to fence without its agent, or with a name it did not make", () => {
  for (const agent of [undefined, "", "build", "career-ops-xyz"]) {
    assert.throws(() => fenceArgs({ cliId: "opencode", args: ["run", "x"], capabilities: CAPS.localReadOnly, opencodeAgent: agent }), /needs the name of the agent/, String(agent));
  }
});

test("opencode is fenced only as `opencode run`", () => {
  for (const args of [["x"], ["serve", "x"], ["--agent", "x", "run", "y"], ["run"]]) {
    assert.throws(() => fence(args), /only as `opencode run <prompt>`/, JSON.stringify(args));
  }
});

test("an argv that already decides OpenCode's permissions or reach is refused, in every spelling yargs accepts", () => {
  const spellings = [
    "--auto", "--yolo", "--dangerously-skip-permissions", "--dangerouslySkipPermissions", "--no-auto", "--auto=true",
    "--agent", "--agent=build", "--pure", "--attach=http://x", "--port", "--password", "--username",
    "--continue", "-c", "--session", "-s", "--fork", "--replay", "--replay-limit", "--replayLimit",
    "--command", "--file", "-f", "--dir", "--share", "--interactive", "-i", "--mini", "-p", "-u", "-cs", "-mi",
    "--yolo.x=1", "--",
  ];
  for (const flag of spellings) {
    assert.throws(() => fence(["run", flag, "x"]), new RegExp(`opencode argv already spells ${JSON.stringify(flag).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), flag);
  }
});

test("options that are not permissions pass, and so does a prompt that mentions them", () => {
  assert.doesNotThrow(() => fence(["run", "--model", "fake/m", "-m", "fake/m", "--format", "json", "--title", "t", "--variant", "high", "x"]));
  assert.doesNotThrow(() => fence(["run", "please run with --auto --agent build -c"]));
});

test("OpenCode grades full for every record, and is allowed for every kind", () => {
  for (const capabilities of Object.values(CAPS)) {
    assert.deepEqual(fencingReport({ cliId: "opencode", cliName: "OpenCode", capabilities }), { level: "full", notice: null });
  }
  for (const kind of KNOWN_KINDS) assert.equal(isCliAllowedForCapabilities("opencode", capabilitiesFor(kind), kind), true, kind);
});

// ---- the version -------------------------------------------------------------------

test("the version gate accepts the checked 1.x range and fails closed on anything else", () => {
  assert.equal(OPENCODE_MIN_VERSION, "1.4.0");
  assert.equal(OPENCODE_UNVERIFIED_VERSION, "2.0.0");
  const cases = [
    ["1.4.0", true, false],
    ["1.19.6\n", true, false],
    ["opencode 1.100.0", true, false],
    ["1.3.9", false, false],
    ["0.15.0", false, false],
    ["2.0.0", false, true],
    ["2.1.0-beta.1", false, true],
    ["", false, false],
    ["no version here", false, false],
  ];
  for (const [output, supported, tooNew] of cases) {
    assert.deepEqual(
      { supported: opencodeVersionSatisfiesFencing(output).supported, tooNew: opencodeVersionSatisfiesFencing(output).tooNew },
      { supported, tooNew },
      JSON.stringify(output),
    );
  }
});

/**
 * A stand-in for an npm install of OpenCode: the package's bin script, next to
 * a package.json naming the version, linked from node_modules/.bin on POSIX
 * and named by an npm shim on Windows, which is what cli-launch.mjs follows.
 * By default the script records its argv, cwd and the environment the fence
 * sets, so a test can see what the run was started with.
 */
function opencodeStandIn(t, { version = "1.19.6", name = "opencode-ai", source } = {}) {
  const root = tempDir(t, "career-ops-opencode-stand-in-");
  const pkg = path.join(root, "node_modules", name);
  const binDir = path.join(root, "node_modules", ".bin");
  fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name, version }));
  const record = path.join(root, "record.json");
  const recorder = [
    'const fs = require("fs");',
    "fs.writeFileSync(" + JSON.stringify(record) + ", JSON.stringify({",
    "  args: process.argv.slice(2),",
    "  cwd: process.cwd(),",
    "  pwd: process.env.PWD ?? null,",
    "  config: process.env.OPENCODE_CONFIG_CONTENT ?? null,",
    "}));",
  ].join("\n");
  const entry = path.join(pkg, "bin", "opencode.cjs");
  fs.writeFileSync(entry, `#!${process.execPath}\n${source ?? recorder}\n`, { mode: 0o755 });
  let bin;
  if (POSIX) {
    bin = path.join(binDir, "opencode");
    fs.symlinkSync(entry, bin);
  } else {
    fs.writeFileSync(path.join(binDir, "opencode.cmd"), `@ECHO off\r\nnode "%~dp0\\..\\${name}\\bin\\opencode.cjs" %*\r\n`);
    fs.writeFileSync(path.join(binDir, "opencode.ps1"), `& "node$exe"  "$basedir/../${name}/bin/opencode.cjs" $args\r\n`);
    bin = path.join(binDir, "opencode.cmd");
  }
  return { bin, root, readRecord: () => JSON.parse(fs.readFileSync(record, "utf8")) };
}

test("the version is read from OpenCode's npm package or its per-platform binary package", (t) => {
  assert.equal(readOpencodePackageVersion(opencodeStandIn(t, { version: "1.4.2" }).bin), "1.4.2");
  assert.equal(readOpencodePackageVersion(opencodeStandIn(t, { version: "1.19.6", name: "opencode-darwin-arm64" }).bin), "1.19.6");
  assert.equal(readOpencodePackageVersion(opencodeStandIn(t, { version: "1.19.6", name: "opencode-linux-x64-musl" }).bin), "1.19.6");
  assert.equal(readOpencodePackageVersion(opencodeStandIn(t, { name: "not-opencode" }).bin), null);
  assert.equal(readOpencodePackageVersion(path.join(os.tmpdir(), "no-such-opencode")), null);
});

test("an OpenCode outside the checked range is refused with a message the user can act on", (t) => {
  assert.throws(() => assertOpencodeVersionSupported(opencodeStandIn(t, { version: "1.3.0" }).bin), /OpenCode 1\.3\.0 is too old.*1\.4\.0 or later/s);
  assert.throws(() => assertOpencodeVersionSupported(opencodeStandIn(t, { version: "2.0.0" }).bin), /OpenCode 2\.0\.0 is newer than the releases career-ops has checked/);
  assert.doesNotThrow(() => assertOpencodeVersionSupported(opencodeStandIn(t, { version: OPENCODE_MIN_VERSION }).bin));
});

test("a binary outside any package falls back to `opencode --version`", { skip: !POSIX && "shebang script" }, (t) => {
  const dir = tempDir(t, "career-ops-opencode-bare-");
  const ok = path.join(dir, "opencode-ok");
  fs.writeFileSync(ok, "#!/bin/sh\necho 1.19.6\n", { mode: 0o755 });
  assert.doesNotThrow(() => assertOpencodeVersionSupported(ok));
  const silent = path.join(dir, "opencode-silent");
  fs.writeFileSync(silent, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  assert.throws(() => assertOpencodeVersionSupported(silent), /Could not read the version of OpenCode/);
  const failing = path.join(dir, "opencode-failing");
  fs.writeFileSync(failing, "#!/bin/sh\necho 1.19.6\nexit 1\n", { mode: 0o755 });
  assert.throws(() => assertOpencodeVersionSupported(failing), /Could not read the version of OpenCode/);
});

// ---- the environment ------------------------------------------------------------

test("an inline config, auto-sharing and experimental features in the environment refuse the run", () => {
  const refused = [
    [{ OPENCODE_CONFIG_CONTENT: "{}" }, /OPENCODE_CONFIG_CONTENT is set/],
    [{ OPENCODE_AUTO_SHARE: "1" }, /OPENCODE_AUTO_SHARE/],
    [{ OPENCODE_AUTO_SHARE: "true" }, /OPENCODE_AUTO_SHARE/],
    [{ OPENCODE_EXPERIMENTAL: "1" }, /OPENCODE_EXPERIMENTAL is set/],
    [{ OPENCODE_EXPERIMENTAL_CODE_MODE: "yes", OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: "true" }, /OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS, OPENCODE_EXPERIMENTAL_CODE_MODE are set/],
  ];
  for (const [env, reason] of refused) assert.throws(() => assertOpencodeEnvSupported(env), reason, JSON.stringify(env));
  const allowed = [
    {},
    { OPENCODE_CONFIG_CONTENT: "" },
    { OPENCODE_AUTO_SHARE: "false" },
    { OPENCODE_AUTO_SHARE: "0" },
    { OPENCODE_EXPERIMENTAL: "false" },
    { OPENCODE_EXPERIMENTAL_EXA: "1", OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX: "4000", OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS: "1000" },
    { OPENCODE_PERMISSION: '{"*":"allow"}', OPENCODE_ENABLE_EXA: "1" },
  ];
  for (const env of allowed) assert.doesNotThrow(() => assertOpencodeEnvSupported(env), JSON.stringify(env));
});

test("OpenCode's folders are worked out from the worker's environment, as OpenCode resolves them", () => {
  const cwd = path.resolve("/work/project");
  const home = path.resolve("/home/u");
  assert.deepEqual(opencodePaths({ HOME: home }, cwd, "linux"), {
    home,
    config: path.join(home, ".config", "opencode"),
    data: path.join(home, ".local", "share", "opencode"),
    configDir: null,
    configFile: null,
  });
  const custom = opencodePaths({ HOME: home, XDG_CONFIG_HOME: "cfg", XDG_DATA_HOME: path.resolve("/data"), OPENCODE_CONFIG_DIR: "extra", OPENCODE_CONFIG: "o.json", OPENCODE_TEST_HOME: path.resolve("/test-home") }, cwd, "linux");
  assert.equal(custom.config, path.join(cwd, "cfg", "opencode"), "a relative override is resolved against the working folder");
  assert.equal(custom.data, path.join(path.resolve("/data"), "opencode"));
  assert.equal(custom.configDir, path.join(cwd, "extra"));
  assert.equal(custom.configFile, path.join(cwd, "o.json"));
  assert.equal(custom.home, path.resolve("/test-home"));
  assert.equal(opencodePaths({ USERPROFILE: home, HOME: "" }, cwd, "win32").home, home, "Windows reads USERPROFILE");
  assert.throws(() => opencodePaths({ HOME: "" }, cwd, "linux"), /HOME is empty/);
});

// ---- reading config -----------------------------------------------------------------

test("JSONC comments and trailing commas are accepted, and strings are left alone", () => {
  const text = '{ // c\n "a": "x // not a comment, ]", /* b */ "b": [1, 2, /* c */ ], "c": {"d": "\\"}",}, // t\n}';
  assert.deepEqual(JSON.parse(stripJsonc(text)), { a: "x // not a comment, ]", b: [1, 2], c: { d: '"}' } });
});

test("{env:} is substituted as is and {file:} as an escaped string, except on a // line", (t) => {
  const dir = tempDir(t, "career-ops-opencode-subst-");
  put(path.join(dir, "name.txt"), 'quoted "name"\n');
  const text = '{"mcp": {env:MCP}, "x": "{file:name.txt}"\n// "{file:missing.txt}"\n}';
  const out = substituteOpencodeVariables(text, { env: { MCP: '{"from-env": {"type": "local"}}' }, dir, home: dir });
  assert.deepEqual(JSON.parse(stripJsonc(out)), { mcp: { "from-env": { type: "local" } }, x: 'quoted "name"' });
  assert.match(out, /\/\/ "\{file:missing\.txt\}"/);
});

/** A project inside a git repo, with config in every place OpenCode reads. */
function configTree(t) {
  const root = tempDir(t, "career-ops-opencode-tree-");
  const home = path.join(root, "home");
  const repo = path.join(root, "outer", "repo");
  const cwd = path.join(repo, "web");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const env = { HOME: home, USERPROFILE: home, OPENCODE_CONFIG: path.join(root, "extra.json"), OPENCODE_CONFIG_DIR: path.join(root, "config-dir") };
  const paths = opencodePaths(env, cwd);
  put(path.join(paths.config, "config.json"), { mcp: { "global-a": { type: "local", command: ["a"] } } });
  put(path.join(paths.config, "opencode.jsonc"), '{ // comment\n "mcp": { "global-b": { "type": "remote", "url": "https://x" }, }, }');
  put(env.OPENCODE_CONFIG, { mcp: { extra: {} } });
  put(path.join(repo, "opencode.json"), { mcp: { "repo-root": {} } });
  put(path.join(cwd, "opencode.jsonc"), { mcp: { "project-web": {} } });
  put(path.join(cwd, ".opencode", "opencode.json"), { mcp: { "dot-web": {} } });
  put(path.join(repo, ".opencode", "opencode.jsonc"), { mcp: { "dot-repo": {} } });
  put(path.join(home, ".opencode", "opencode.json"), { mcp: { "home-dot": {} } });
  put(path.join(env.OPENCODE_CONFIG_DIR, "opencode.json"), { mcp: { "config-dir": {} } });
  put(path.join(root, "outer", "opencode.json"), { mcp: { "above-git-root": {} } });
  return { root, home, repo, cwd, env, paths };
}

test("every config file OpenCode reads before the fence is read, and none above the git root", (t) => {
  const { cwd, env, paths, repo } = configTree(t);
  assert.deepEqual(opencodeProjectDirs(cwd), [cwd, repo]);
  const names = opencodeMcpServerNames(readOpencodeConfigLayers({ env, cwd, paths }));
  assert.deepEqual(names, ["config-dir", "dot-repo", "dot-web", "extra", "global-a", "global-b", "home-dot", "project-web", "repo-root"]);
  assert.deepEqual(opencodeConfigDirectories(paths, cwd), [
    paths.config,
    path.join(cwd, ".opencode"),
    path.join(repo, ".opencode"),
    path.join(paths.home, ".opencode"),
    env.OPENCODE_CONFIG_DIR,
  ]);
});

test("a project outside any git repo is walked to the top of the file system", (t) => {
  const dir = tempDir(t, "career-ops-opencode-nogit-");
  const dirs = opencodeProjectDirs(path.join(dir, "a"));
  assert.equal(dirs[0], path.join(dir, "a"));
  assert.equal(dirs.at(-1), path.parse(dir).root);
});

test("a config file that cannot be parsed, or that is not an object, refuses the run", (t) => {
  for (const [content, reason] of [["{ nope", /could not parse the OpenCode config file/], ["[1]", /does not hold a JSON object/], ["null", /does not hold a JSON object/]]) {
    const { cwd, env, paths } = configTree(t);
    put(path.join(cwd, "opencode.json"), content);
    assert.throws(() => readOpencodeConfigLayers({ env, cwd, paths }), reason, content);
  }
});

test("a config parse error does not quote the config, whose substituted values can be secrets", (t) => {
  const { cwd, env, paths } = configTree(t);
  put(path.join(cwd, "opencode.json"), '{"provider": {"x": {"options": {"apiKey": {env:CAREER_OPS_TEST_KEY}}}}}');
  assert.throws(
    () => readOpencodeConfigLayers({ env: { ...env, CAREER_OPS_TEST_KEY: "sk-SECRET-123" }, cwd, paths }),
    // V8 quotes about ten characters either side of the failure, so look
    // for the start of the value, not all of it.
    (error) => /could not parse the OpenCode config file/.test(error.message) && !error.message.includes("sk-SEC"),
  );
});

test("an MCP server whose name OpenCode would substitute again refuses the run", () => {
  assert.throws(
    () => opencodeMcpServerNames([{ file: "f.json", config: { mcp: { "{env:X}": {} } } }]),
    /names an MCP server "\{env:X\}"/,
  );
  assert.deepEqual(opencodeMcpServerNames([{ file: "a", config: { mcp: "not an object" } }, { file: "b", config: {} }]), []);
});

test("plugin files and custom tools in any config folder refuse the run, in any case", (t) => {
  for (const [sub, file, kind] of [["tool", "x.ts", "custom tool"], ["tools", "x.js", "custom tool"], ["plugin", "p.js", "plugin"], ["plugins", "p.ts", "plugin"], ["Tool", "X.JS", "custom tool"]]) {
    const { cwd, paths } = configTree(t);
    for (const dir of opencodeConfigDirectories(paths, cwd)) {
      const target = path.join(dir, sub, file);
      put(target, "export default {}");
      assert.throws(() => assertNoOpencodeCodeFiles(opencodeConfigDirectories(paths, cwd)), new RegExp(`would load the ${kind}`), target);
      fs.rmSync(path.join(dir, sub), { recursive: true });
    }
  }
  const { cwd, paths } = configTree(t);
  put(path.join(cwd, ".opencode", "tool", "README.md"), "docs, not code");
  put(path.join(cwd, ".opencode", "commands", "career-ops.md"), "a command");
  put(path.join(cwd, ".opencode", "skills", "career-ops", "SKILL.md"), "a skill");
  put(path.join(cwd, ".opencode", "plugin"), "a file, not a folder");
  assert.doesNotThrow(() => assertNoOpencodeCodeFiles(opencodeConfigDirectories(paths, cwd)));
});

test("a config file that lists plugins refuses the run", () => {
  assert.throws(() => assertNoOpencodePlugins([{ file: "g.json", config: { plugin: ["opencode-foo"] } }]), /g\.json loads plugins/);
  assert.throws(() => assertNoOpencodePlugins([{ file: "g.json", config: { plugin: "opencode-foo" } }]), /loads plugins/);
  assert.doesNotThrow(() => assertNoOpencodePlugins([{ file: "g.json", config: { plugin: [] } }, { file: "h.json", config: {} }]));
});

test("a legacy TOML global config refuses the run", (t) => {
  const { paths } = configTree(t);
  assert.doesNotThrow(() => assertNoOpencodeLegacyConfig(paths));
  put(path.join(paths.config, "config"), 'model = "x"');
  assert.throws(() => assertNoOpencodeLegacyConfig(paths), /legacy config file/);
});

// ---- sources merged after the fence ----------------------------------------------------

test("managed config, in the folder or a macOS profile, refuses the run", (t) => {
  const dir = tempDir(t, "career-ops-opencode-managed-");
  const plist = path.join(dir, "ai.opencode.managed.plist");
  assert.doesNotThrow(() => assertNoOpencodeManagedConfig({ managedDir: dir, platform: "darwin", plists: [plist] }));
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    put(path.join(dir, name), "{}");
    assert.throws(() => assertNoOpencodeManagedConfig({ managedDir: dir, platform: "linux", plists: [] }), /managed config/, name);
    fs.rmSync(path.join(dir, name));
  }
  put(plist, "<plist/>");
  assert.throws(() => assertNoOpencodeManagedConfig({ managedDir: dir, platform: "darwin", plists: [plist] }), /managed config at .*ai\.opencode\.managed\.plist/);
  assert.doesNotThrow(() => assertNoOpencodeManagedConfig({ managedDir: dir, platform: "linux", plists: [plist] }), "profiles are macOS only");
});

test("the managed config folder is the one OpenCode reads on each platform", () => {
  assert.equal(opencodeManagedConfigDir({}, "darwin"), "/Library/Application Support/opencode");
  assert.equal(opencodeManagedConfigDir({}, "linux"), "/etc/opencode");
  assert.equal(opencodeManagedConfigDir({}, "win32"), "C:\\ProgramData\\opencode");
  assert.equal(opencodeManagedConfigDir({ ProgramData: "D:\\PD" }, "win32"), "D:\\PD\\opencode");
  assert.equal(opencodeManagedConfigDir({ OPENCODE_TEST_MANAGED_CONFIG_DIR: "/m" }, "linux"), "/m");
});

test("a provider that serves remote config refuses the run; ordinary logins do not", (t) => {
  const { env, paths } = configTree(t);
  assert.doesNotThrow(() => assertNoOpencodeRemoteConfig({ env, paths }));
  put(path.join(paths.data, "auth.json"), { anthropic: { type: "api", key: "never-printed" } });
  assert.doesNotThrow(() => assertNoOpencodeRemoteConfig({ env, paths }));
  put(path.join(paths.data, "auth.json"), { "https://corp.example": { type: "wellknown", key: "k", token: "t" } });
  assert.throws(() => assertNoOpencodeRemoteConfig({ env, paths }), /logged in to https:\/\/corp\.example/);
  fs.rmSync(path.join(paths.data, "auth.json"));
  assert.throws(() => assertNoOpencodeRemoteConfig({ env: { ...env, OPENCODE_AUTH_CONTENT: JSON.stringify({ "https://c": { type: "wellknown" } }) }, paths }), /OPENCODE_AUTH_CONTENT/);
  assert.throws(() => assertNoOpencodeRemoteConfig({ env: { ...env, OPENCODE_AUTH_CONTENT: "{oops" }, paths }), /could not parse/);
  try {
    assertNoOpencodeRemoteConfig({ env: { ...env, OPENCODE_AUTH_CONTENT: JSON.stringify({ x: { type: "wellknown", key: "SECRET-KEY" } }) }, paths });
  } catch (error) {
    assert.doesNotMatch(String(error), /SECRET-KEY/, "credentials never reach the message");
  }
});

/** An OpenCode-shaped database with an account_state table, as 1.4.0 and 1.19.6 create it. */
function opencodeDb(file, activeOrg) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE account_state (id integer PRIMARY KEY, active_account_id text, active_org_id text);");
  if (activeOrg !== undefined) db.prepare("INSERT INTO account_state (id, active_account_id, active_org_id) VALUES (1, 'acc', ?)").run(activeOrg);
  db.close();
}

test("a console login to an organization refuses the run; no login, or none chosen, does not", (t) => {
  const { env, paths } = configTree(t);
  assert.deepEqual(opencodeDatabases({ env, paths }), []);
  const main = path.join(paths.data, "opencode.db");
  opencodeDb(main, null);
  assert.doesNotThrow(() => assertNoOpencodeConsoleOrg(opencodeDatabases({ env, paths })));
  const beta = path.join(paths.data, "opencode-beta.db");
  opencodeDb(beta, "org_123");
  put(path.join(paths.data, "opencode.db.bak"), "not a database we read");
  assert.deepEqual(opencodeDatabases({ env, paths }).sort(), [beta, main].sort());
  assert.throws(() => assertNoOpencodeConsoleOrg(opencodeDatabases({ env, paths })), /logged in to an organization/);
  const empty = path.join(paths.data, "empty.db");
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  new DatabaseSync(empty).close();
  assert.doesNotThrow(() => assertNoOpencodeConsoleOrg([empty]), "a database without the table has no login");
  const broken = path.join(paths.data, "broken.db");
  put(broken, "this is not sqlite ".repeat(100));
  assert.throws(() => assertNoOpencodeConsoleOrg([broken]), /could not read OpenCode's database/);
  assert.doesNotThrow(() => assertNoOpencodeConsoleOrg([path.join(paths.data, "missing.db")]));
});

test("OPENCODE_DB picks the database, as OpenCode does", (t) => {
  const { env, paths } = configTree(t);
  assert.deepEqual(opencodeDatabases({ env: { ...env, OPENCODE_DB: ":memory:" }, paths }), []);
  assert.deepEqual(opencodeDatabases({ env: { ...env, OPENCODE_DB: "custom.db" }, paths }), [path.join(paths.data, "custom.db")]);
  const absolute = path.join(paths.home, "elsewhere.db");
  assert.deepEqual(opencodeDatabases({ env: { ...env, OPENCODE_DB: absolute }, paths }), [absolute]);
});

// ---- the agent watch ---------------------------------------------------------------------

test("a worker OpenCode reports running as its default agent is stopped", () => {
  const fakeChild = () => {
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kills: [] });
    child.kill = (signal) => child.kills.push(signal);
    return child;
  };
  for (const message of [
    `! agent "${AGENT}" not found. Falling back to default agent\n`,
    `! agent "${AGENT}" is a subagent, not a primary agent. Falling back to default agent\n`,
  ]) {
    const child = fakeChild();
    watchOpencodeAgent(child);
    child.stderr.write(message);
    assert.deepEqual(child.kills, ["SIGKILL"], message);
  }
  const split = fakeChild();
  watchOpencodeAgent(split);
  split.stderr.write(`${"x".repeat(10_000)}! agent "${AGENT}" not found. Falling ba`);
  split.stderr.write(`ck to default agent\n${"y".repeat(10_000)}`);
  assert.deepEqual(split.kills, ["SIGKILL"], "split across two long chunks");
  const unrelated = fakeChild();
  watchOpencodeAgent(unrelated);
  unrelated.stderr.write("> career-ops-0123456789abcdef · fake/m\nINFO falling asleep\n");
  assert.deepEqual(unrelated.kills, []);
  assert.doesNotThrow(() => watchOpencodeAgent(Object.assign(new EventEmitter(), { stderr: null })));
});

// ---- preparing the fence ----------------------------------------------------------------

/** A home with no OpenCode config of its own and an empty managed-config folder. */
function isolatedEnv(t) {
  const home = tempDir(t, "career-ops-opencode-home-");
  const managed = path.join(home, "managed");
  fs.mkdirSync(managed);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENCODE_|XDG_)/.test(key)));
  return { ...env, HOME: home, USERPROFILE: home, OPENCODE_TEST_MANAGED_CONFIG_DIR: managed };
}

/**
 * Every file and folder under `dir`, relative, so a test can see nothing was
 * added. walkTree, as tests/walk-tree.test.mjs requires of every walk here.
 */
function snapshot(dir) {
  const dirs = [];
  const files = walkTree(dir, { onDir: (abs) => dirs.push(abs), onError: "throw" });
  return [...dirs, ...files].map((abs) => path.relative(dir, abs)).sort();
}

test("prepareOpencodeFence defines a fresh agent in the environment, writes nothing, and pins PWD", (t) => {
  const { bin } = opencodeStandIn(t);
  const cwd = tempDir(t, "career-ops-opencode-prepare-");
  const env = isolatedEnv(t);
  put(path.join(env.HOME, ".config", "opencode", "opencode.json"), { mcp: { playwright: { type: "local", command: ["npx", "x"] } } });
  const beforeHome = snapshot(env.HOME);
  const beforeCwd = snapshot(cwd);
  const ours = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("career-ops-opencode")).sort();
  const beforeTmp = ours();
  const first = prepareOpencodeFence({ binPath: bin, capabilities: CAPS.workspaceWrite, env, cwd, plists: [] });
  const second = prepareOpencodeFence({ binPath: bin, capabilities: CAPS.workspaceWrite, env, cwd, plists: [] });
  assert.match(first.agentName, OPENCODE_AGENT_NAME);
  assert.notEqual(first.agentName, second.agentName, "a new name for every run");
  assert.deepEqual(JSON.parse(first.env.OPENCODE_CONFIG_CONTENT), opencodeFenceConfig(CAPS.workspaceWrite, { agentName: first.agentName, toolOutputGlob: opencodeToolOutputGlob(env), mcpServerNames: ["playwright"] }));
  assert.equal(first.env.PWD, cwd);
  assert.equal(env.OPENCODE_CONFIG_CONTENT, undefined, "the caller's environment is not changed");
  assert.deepEqual(snapshot(env.HOME), beforeHome);
  assert.deepEqual(snapshot(cwd), beforeCwd);
  assert.deepEqual(ours(), beforeTmp, "nothing is written to the temp folder");
});

test("each condition the fence cannot vouch for refuses before anything starts", (t) => {
  const current = opencodeStandIn(t).bin;
  const cwd = tempDir(t, "career-ops-opencode-refused-");
  const attempts = [
    [(env) => ({ binPath: opencodeStandIn(t, { version: "1.2.0" }).bin, env }), /too old/],
    [(env) => ({ binPath: opencodeStandIn(t, { version: "2.0.0" }).bin, env }), /newer than the releases/],
    [(env) => ({ binPath: current, env: { ...env, OPENCODE_CONFIG_CONTENT: "{}" } }), /OPENCODE_CONFIG_CONTENT is set/],
    [(env) => ({ binPath: current, env: { ...env, OPENCODE_EXPERIMENTAL: "true" } }), /Experimental OpenCode features/],
    [(env) => (put(path.join(env.OPENCODE_TEST_MANAGED_CONFIG_DIR, "opencode.json"), "{}"), { binPath: current, env }), /managed config/],
    [(env) => (put(path.join(env.HOME, ".local", "share", "opencode", "auth.json"), { "https://c": { type: "wellknown" } }), { binPath: current, env }), /remote config/],
    [(env) => (opencodeDb(path.join(env.HOME, ".local", "share", "opencode", "opencode.db"), "org_1"), { binPath: current, env }), /organization/],
    [(env) => (put(path.join(env.HOME, ".config", "opencode", "config"), ""), { binPath: current, env }), /legacy config/],
    [(env) => (put(path.join(env.HOME, ".config", "opencode", "plugin", "p.ts"), ""), { binPath: current, env }), /would load the plugin/],
    [(env) => (put(path.join(env.HOME, ".config", "opencode", "opencode.json"), { plugin: ["x"] }), { binPath: current, env }), /loads plugins/],
    [(env) => (put(path.join(env.HOME, ".config", "opencode", "opencode.json"), "{"), { binPath: current, env }), /could not parse/],
    [(env) => ({ binPath: current, env: { ...env, HOME: "", USERPROFILE: "" } }), /HOME is empty|USERPROFILE is empty/],
  ];
  for (const [make, reason] of attempts) {
    const options = make(isolatedEnv(t));
    assert.throws(() => prepareOpencodeFence({ ...options, capabilities: CAPS.localReadOnly, cwd, plists: [] }), reason);
  }
});

// ---- the spawn path ------------------------------------------------------------------------

/** Point os.tmpdir() at a private folder for the test, so anything left behind can be counted. */
function privateTmp(t) {
  const dir = tempDir(t, "career-ops-opencode-tmp-");
  const keys = ["TMPDIR", "TEMP", "TMP"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) process.env[key] = dir;
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  return dir;
}

const closed = (child) =>
  new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });

test("spawnHeadlessCli starts OpenCode as the record's agent, in the worker's folder", async (t) => {
  for (const kind of ["pdf", "research", "fix-portal", "made-up-kind"]) {
    const capabilities = capabilitiesFor(kind);
    const { bin, readRecord } = opencodeStandIn(t);
    const cwd = tempDir(t, "career-ops-opencode-spawn-");
    const env = { ...isolatedEnv(t), PWD: path.resolve("/somewhere/else") };
    const child = spawnHeadlessCli(bin, ["run", "PROMPT"], { cwd, env }, { cliId: "opencode", capabilities });
    assert.equal((await closed(child)).code, 0, kind);
    const record = readRecord();
    const config = JSON.parse(record.config);
    const agent = record.args[record.args.indexOf("--agent") + 1];
    assert.deepEqual(record.args, ["run", "--pure", "--agent", agent, "--", "PROMPT"], kind);
    assert.match(agent, OPENCODE_AGENT_NAME, kind);
    assert.deepEqual(Object.keys(config.agent), [agent], `${kind}: the agent run is the one defined`);
    assert.deepEqual(config.agent[agent].permission, opencodeAgentPermission(capabilities, { toolOutputGlob: opencodeToolOutputGlob(env) }), kind);
    assert.equal(config.default_agent, agent, `${kind}: a missing agent cannot fall back to build`);
    assert.equal(record.pwd, cwd, `${kind}: PWD points at the worker's folder, not the server's`);
    assert.equal(fs.realpathSync(record.cwd), cwd, kind);
  }
});

const LONG_RUNNING = `
const fs = require("fs");
setTimeout(() => { fs.writeFileSync(process.env.STAND_IN_MARKER, "acted"); process.exit(0); }, Number(process.env.STAND_IN_DELAY ?? 1500));
if (process.env.STAND_IN_FAIL === "1") { process.stderr.write("boom\\n"); process.exit(1); }
if (process.env.STAND_IN_FALLBACK === "1") process.stderr.write('! agent "' + process.argv[process.argv.indexOf("--agent") + 1] + '" not found. Falling back to default agent\\n');
`;

test("nothing is left behind after a run that succeeds, fails or is stopped", async (t) => {
  // Everything the test itself needs is made first; the temp folder the runs
  // see is then empty, and must still be empty afterwards.
  const { bin } = opencodeStandIn(t, { source: LONG_RUNNING });
  const cwd = tempDir(t, "career-ops-opencode-artifacts-");
  const markers = tempDir(t, "career-ops-opencode-markers-");
  const envs = [isolatedEnv(t), isolatedEnv(t), isolatedEnv(t)];
  const tmp = privateTmp(t);
  const before = { tmp: snapshot(tmp), cwd: snapshot(cwd) };
  const start = (extra) => spawnHeadlessCli(bin, ["run", "x"], { cwd, env: { ...envs.pop(), STAND_IN_MARKER: path.join(markers, "acted"), STAND_IN_DELAY: "50", ...extra } }, { cliId: "opencode", capabilities: CAPS.localReadOnly });

  assert.equal((await closed(start({}))).code, 0, "success");
  assert.equal((await closed(start({ STAND_IN_FAIL: "1" }))).code, 1, "failure");
  const stopped = start({ STAND_IN_DELAY: "60000" });
  setTimeout(() => stopped.kill("SIGTERM"), 200);
  const { code, signal } = await closed(stopped);
  assert.ok(signal !== null || code !== 0, "cancelled");
  assert.deepEqual({ tmp: snapshot(tmp), cwd: snapshot(cwd) }, before);
});

test("a worker OpenCode starts as its default agent is killed before it acts, on every OS", async (t) => {
  const { bin } = opencodeStandIn(t, { source: LONG_RUNNING });
  const work = tempDir(t, "career-ops-opencode-fallback-");
  const runOnce = async (fallback) => {
    const marker = path.join(work, `acted-${fallback}`);
    const child = spawnHeadlessCli(bin, ["run", "x"], { cwd: work, env: { ...isolatedEnv(t), STAND_IN_MARKER: marker, STAND_IN_FALLBACK: fallback } }, { cliId: "opencode", capabilities: CAPS.localReadOnly });
    child.stdout?.resume();
    await closed(child);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return fs.existsSync(marker);
  };
  assert.equal(await runOnce("0"), true, "control: a worker running as the fence agent runs to the end");
  assert.equal(await runOnce("1"), false, "the worker was stopped before acting");
});

test("spawnHeadlessCli refuses an argv that spells permissions, an old OpenCode and managed config, spawning nothing", (t) => {
  const { bin, root } = opencodeStandIn(t);
  const cwd = tempDir(t, "career-ops-opencode-refuse-spawn-");
  assert.throws(
    () => spawnHeadlessCli(bin, ["run", "--auto", "x"], { cwd, env: isolatedEnv(t) }, { cliId: "opencode", capabilities: CAPS.workspaceWrite }),
    /opencode argv already spells "--auto"/,
  );
  const old = opencodeStandIn(t, { version: "1.0.0" });
  assert.throws(() => spawnHeadlessCli(old.bin, ["run", "x"], { cwd, env: isolatedEnv(t) }, { cliId: "opencode", capabilities: CAPS.localReadOnly }), /too old/);
  const managed = isolatedEnv(t);
  put(path.join(managed.OPENCODE_TEST_MANAGED_CONFIG_DIR, "opencode.jsonc"), "{}");
  assert.throws(() => spawnHeadlessCli(bin, ["run", "x"], { cwd, env: managed }, { cliId: "opencode", capabilities: CAPS.localReadOnly }), /managed config/);
  assert.equal(fs.existsSync(path.join(root, "record.json")), false, "the binary never ran");
  assert.equal(fs.existsSync(path.join(old.root, "record.json")), false);
});

test("the oversized-prompt check measures an OpenCode launch instead of failing on it", (t) => {
  const { bin } = opencodeStandIn(t);
  const root = tempDir(t, "career-ops-opencode-spill-");
  const fencing = { cliId: "opencode", capabilities: CAPS.localReadOnly };
  const buildArgs = (prompt) => ["run", prompt];
  const small = spillOversizedPrompt({ prompt: "short", buildArgs, binPath: bin, fencing, root });
  assert.deepEqual(small, { spilled: false, args: ["run", "short"] });
  const big = spillOversizedPrompt({ prompt: "x".repeat(200_000), buildArgs, binPath: bin, fencing, root });
  t.after(() => big.cleanup?.());
  assert.equal(big.spilled, true);
  assert.match(big.args[1], /Your complete task is in the file/);
});
