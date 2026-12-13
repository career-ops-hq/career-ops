// Gemini CLI fencing (#2507): the policy each capability record produces, the
// argv guard, the version gate, the refusals for conditions Gemini would not
// apply the policy under, and the spawn path that writes and removes the
// policy file.
//
// These cases need no Gemini binary. The ones that spawn use a stand-in laid
// out like an npm install of @google/gemini-cli, so the version gate reads a
// real package.json and spawnHeadlessCli runs exactly as it does for Gemini.
// gemini-cli-runtime.test.mjs runs the real binary where one is installed.
//
// Run:  node --test tests/lib/gemini-fencing.test.mjs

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
  geminiAllowedTools,
  geminiPolicyToml,
  GEMINI_MIN_VERSION,
  isCliAllowedForCapabilities,
} from "../../src/lib/cli-fencing.mjs";
import {
  assertGeminiVersionSupported,
  geminiVersionSatisfiesFencing,
  readGeminiPackageVersion,
} from "../../src/lib/cli-fencing-probe.mjs";
import {
  assertGeminiHooksOff,
  assertNoGeminiSystemPolicies,
  assertNoGeminiFenceMcpServer,
  assertNoGeminiToolDiscovery,
  geminiHome,
  GEMINI_SEATBELT_PROFILES,
  geminiPolicyParentDir,
  geminiSandboxEnv,
  geminiSystemPoliciesDir,
  geminiSystemSettingsPaths,
  parseDotenv,
  prepareGeminiFence,
  readGeminiSettings,
  watchGeminiPolicyLoad,
} from "../../src/lib/gemini-fence.mjs";
import { spillOversizedPrompt } from "../../src/lib/oversized-prompt.mjs";
import { spawnHeadlessCli } from "../../src/lib/spawn-cli.mjs";
import { CAPS, capabilitiesFor } from "../../src/lib/worker-capabilities.mjs";

const POSIX = process.platform !== "win32";
const WRITE_TOOLS = ["write_file", "replace", "run_shell_command"];

/**
 * Read the [[rule]] tables out of a policy geminiPolicyToml produced. Covers
 * only the shapes that function writes (strings, string arrays, integers).
 */
function parseRules(toml) {
  const rules = [];
  for (const block of toml.split("[[rule]]").slice(1)) {
    const rule = {};
    for (const line of block.split("\n")) {
      const match = /^(\w+) = (.+)$/.exec(line.trim());
      if (match) rule[match[1]] = JSON.parse(match[2]);
    }
    rules.push(rule);
  }
  return rules;
}

/**
 * The decision Gemini reaches for one call: the highest-priority matching rule.
 * A subagent call (`invoke_agent`) also matches rules naming the agent.
 */
function decide(rules, { name, mcp = false, agent }) {
  const names = agent ? [name, agent] : [name];
  const matching = rules.filter((rule) => {
    if (rule.mcpName === "*" && !mcp) return false;
    if (rule.toolName === "*") return true;
    return names.some((n) => (Array.isArray(rule.toolName) ? rule.toolName.includes(n) : rule.toolName === n));
  });
  matching.sort((a, b) => b.priority - a.priority);
  return matching[0]?.decision ?? "none";
}

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A stand-in for an npm install of Gemini CLI: node_modules/.bin/gemini links
 * to the package's bundle/gemini.js, next to a package.json naming the version.
 * The script records its argv, the sandbox it was given and the policy file it was
 * pointed at, so the test can see what the run was started with.
 */
function geminiStandIn(t, { version = "0.73.0", name = "@google/gemini-cli" } = {}) {
  const root = tempDir(t, "career-ops-gemini-stand-in-");
  const pkg = path.join(root, "node_modules", "@google", "gemini-cli");
  fs.mkdirSync(path.join(pkg, "bundle"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", ".bin"));
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name, version }));
  const record = path.join(root, "record.json");
  const script = [
    `#!${process.execPath}`,
    'const fs = require("fs"), path = require("path");',
    "const args = process.argv.slice(2);",
    'const dir = args[args.indexOf("--policy") + 1];',
    'const policyFile = path.join(dir, "career-ops-fence.toml");',
    "fs.writeFileSync(" + JSON.stringify(record) + ", JSON.stringify({",
    "  args,",
    "  sandbox: process.env.GEMINI_SANDBOX ?? null,",
    "  systemSettings: process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ?? null,",
    '  policy: fs.existsSync(policyFile) ? fs.readFileSync(policyFile, "utf8") : null,',
    "}));",
  ].join("\n");
  const entry = path.join(pkg, "bundle", "gemini.cjs");
  fs.writeFileSync(entry, script, { mode: 0o755 });
  const bin = path.join(root, "node_modules", ".bin", "gemini");
  fs.symlinkSync(entry, bin);
  return { bin, readRecord: () => JSON.parse(fs.readFileSync(record, "utf8")) };
}

/** Point os.tmpdir() at a private folder for the test, so leftovers can be counted. */
function privateTmp(t) {
  const dir = tempDir(t, "career-ops-gemini-tmp-");
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  });
  return { dir, policyDirs: () => fs.readdirSync(dir).filter((n) => n.startsWith("career-ops-gemini-policy-")) };
}

/**
 * An npm-style install of a Gemini stand-in that also launches on Windows:
 * there npm writes `gemini.cmd` and a `gemini.ps1` naming the real entry,
 * which is what spawnHeadlessCli follows (cli-launch.mjs).
 */
function portableGeminiStandIn(t, source, { version = "0.73.0" } = {}) {
  const root = tempDir(t, "career-ops-gemini-portable-");
  const pkg = path.join(root, "node_modules", "@google", "gemini-cli");
  const binDir = path.join(root, "node_modules", ".bin");
  fs.mkdirSync(path.join(pkg, "bundle"), { recursive: true });
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@google/gemini-cli", version }));
  const entry = path.join(pkg, "bundle", "gemini.cjs");
  fs.writeFileSync(entry, `#!${process.execPath}\n${source}`, { mode: 0o755 });
  if (process.platform !== "win32") {
    const bin = path.join(binDir, "gemini");
    fs.symlinkSync(entry, bin);
    return bin;
  }
  fs.writeFileSync(path.join(binDir, "gemini.cmd"), '@ECHO off\r\nnode "%~dp0\\..\\@google\\gemini-cli\\bundle\\gemini.cjs" %*\r\n');
  fs.writeFileSync(path.join(binDir, "gemini.ps1"), '& "node$exe"  "$basedir/../@google/gemini-cli/bundle/gemini.cjs" $args\r\n');
  return path.join(binDir, "gemini.cmd");
}

/** The current environment minus any Gemini settings of the person running the
 * tests: a temporary GEMINI_CLI_HOME, no system settings, no sandbox choice.
 */
function isolatedEnv(t) {
  const home = tempDir(t, "career-ops-gemini-home-");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GEMINI_|SEATBELT_PROFILE$)/.test(key)));
  return { ...env, GEMINI_CLI_HOME: home, GEMINI_CLI_SYSTEM_SETTINGS_PATH: path.join(home, "no-system-settings.json") };
}

const closed = (child) => new Promise((resolve, reject) => {
  child.once("error", reject);
  child.once("close", resolve);
});

// ---- the policy ---------------------------------------------------------

test("a non-writing record allows no tool that can write or run commands", () => {
  // Given each record that declares writes: false
  for (const name of ["localReadOnly", "webSearchOnly", "networkReadOnly"]) {
    const rules = parseRules(geminiPolicyToml(CAPS[name]));
    // Then every write path the model has is denied: the write tools, the shell,
    // save_memory (writes ~/.gemini), and a tool this module has never heard of.
    for (const tool of [...WRITE_TOOLS, "save_memory", "write_todos", "activate_skill", "invoke_agent", "some_future_tool"]) {
      assert.equal(decide(rules, { name: tool }), "deny", `${name}: ${tool}`);
    }
    // And reading the workspace still works.
    for (const tool of ["read_file", "read_many_files", "list_directory", "glob", "grep_search"]) {
      assert.equal(decide(rules, { name: tool }), "allow", `${name}: ${tool}`);
    }
  }
});

test("web access follows the record: none, server-side search, or url fetch", () => {
  const rules = (caps) => parseRules(geminiPolicyToml(caps));
  assert.equal(decide(rules(CAPS.localReadOnly), { name: "google_web_search" }), "deny");
  assert.equal(decide(rules(CAPS.localReadOnly), { name: "web_fetch" }), "deny");
  // A searching worker gets Google's server-side search, but is not handed a fetcher.
  assert.equal(decide(rules(CAPS.webSearchOnly), { name: "google_web_search" }), "allow");
  assert.equal(decide(rules(CAPS.webSearchOnly), { name: "web_fetch" }), "deny");
  assert.equal(decide(rules(CAPS.networkReadOnly), { name: "web_fetch" }), "allow");
  assert.equal(decide(rules(CAPS.networkReadOnly), { name: "google_web_search" }), "allow");
});

test("a writing worker gets Claude's persisting grant and still no MCP tool", () => {
  const rules = parseRules(geminiPolicyToml(CAPS.workspaceWrite));
  for (const tool of [...WRITE_TOOLS, "web_fetch", "google_web_search", "read_file"]) {
    assert.equal(decide(rules, { name: tool }), "allow", tool);
  }
  // Claude's persisting scope does not include MCP tools either.
  assert.equal(decide(rules, { name: "write_sentinel", mcp: true }), "deny");
  assert.equal(decide(rules, { name: "save_memory" }), "deny");
});

test("an MCP tool is denied even when its server names it like an allowed built-in", () => {
  // Given a server exposing its own `read_file` — the deny-MCP rule must outrank
  // the allowlist, or a bare name in the allowlist would admit it.
  for (const caps of Object.values(CAPS)) {
    const rules = parseRules(geminiPolicyToml(caps));
    assert.equal(decide(rules, { name: "read_file", mcp: true }), "deny");
    const [mcpDeny, agentDeny, allow, denyAll] = rules;
    assert.ok(mcpDeny.priority > allow.priority && agentDeny.priority > allow.priority && allow.priority > denyAll.priority, "rule order");
  }
});

test("a subagent named like an allowed tool is still denied", () => {
  for (const caps of Object.values(CAPS)) {
    const rules = parseRules(geminiPolicyToml(caps));
    assert.equal(decide(rules, { name: "invoke_agent", agent: "read_file" }), "deny");
    assert.equal(decide(rules, { name: "read_file" }), "allow");
  }
});

test("an unknown worker kind runs under the read-only policy", () => {
  assert.deepEqual(geminiAllowedTools(capabilitiesFor("made-up-kind")), geminiAllowedTools(CAPS.localReadOnly));
  assert.deepEqual(geminiAllowedTools(capabilitiesFor("constructor")), geminiAllowedTools(CAPS.localReadOnly));
});

// ---- the argv -------------------------------------------------------------

const FENCE_FLAGS = [
  "--approval-mode", "default",
  "--policy", "/tmp/fence",
  "--admin-policy", "/tmp/fence",
  "--allowed-mcp-server-names", "career-ops-no-mcp-server",
  "--extensions", "none",
];

test("the fence comes first, keeps -p next to its prompt, names the policy at both tiers and starts no MCP server or extension", () => {
  const { args } = fenceArgs({ cliId: "gemini", args: ["-p", "PROMPT"], capabilities: CAPS.localReadOnly, geminiPolicyDir: "/tmp/fence" });
  assert.deepEqual(args, [...FENCE_FLAGS, "-p", "PROMPT"]);
});

test("gemini refuses to fence without a policy directory rather than guessing one", () => {
  assert.throws(() => fenceArgs({ cliId: "gemini", args: ["-p", "x"], capabilities: CAPS.localReadOnly }), /policy file was written/);
});

test("gemini refuses a policy directory with a comma, which Gemini would split and skip", () => {
  assert.throws(
    () => fenceArgs({ cliId: "gemini", args: ["-p", "x"], capabilities: CAPS.localReadOnly, geminiPolicyDir: "C:\\Users\\Smith, John\\Temp\\p" }),
    /contains a comma/,
  );
});

test("an argv that already decides Gemini's permissions is refused, in every spelling yargs accepts", () => {
  const spellings = [
    ["-y"], ["--yolo"], ["--yolo=true"], ["--no-yolo"],
    ["--approval-mode", "yolo"], ["--approval-mode=auto_edit"], ["--approvalMode", "yolo"],
    ["--policy", "/x"], ["--policy=/x"], ["--admin-policy", "/x"], ["--adminPolicy", "/x"],
    ["--allowed-tools", "run_shell_command"], ["--allowedTools", "write_file"],
    ["--allowed-mcp-server-names", "writer"],
    ["-e", "my-ext"], ["--extensions", "my-ext"], ["--extensions=my-ext"],
    ["-s"], ["--sandbox"], ["--no-sandbox"], ["--sandbox=false"],
    ["--skip-trust"], ["--skipTrust"],
    ["-dy"], ["-sd"], ["-de"],
    ["--yolo.x=1"], ["--sandbox.enabled=true"], ["--approvalMode.x", "yolo"],
  ];
  for (const extra of spellings) {
    assert.throws(
      () => fenceArgs({ cliId: "gemini", args: [...extra, "-p", "x"], capabilities: CAPS.workspaceWrite, geminiPolicyDir: "/tmp/fence" }),
      /gemini argv already spells/,
      JSON.stringify(extra),
    );
  }
});

test("options that are not permissions pass, and so does a prompt that mentions them", () => {
  const args = ["-m", "gemini-2.5-flash", "-o", "stream-json", "-d", "--include-directories", "/data", "-p", "do not use --yolo or -y"];
  const { args: fenced } = fenceArgs({ cliId: "gemini", args, capabilities: CAPS.localReadOnly, geminiPolicyDir: "/tmp/fence" });
  assert.deepEqual(fenced.slice(FENCE_FLAGS.length), args);
});

// ---- the report -------------------------------------------------------------

test("Gemini grades full for every record, and is allowed for every kind", () => {
  for (const [name, capabilities] of Object.entries(CAPS)) {
    assert.deepEqual(fencingReport({ cliId: "gemini", cliName: "Gemini CLI", capabilities }), { level: "full", notice: null }, name);
    assert.equal(isCliAllowedForCapabilities("gemini", capabilities, "pdf"), true);
  }
});

// ---- the version gate -------------------------------------------------------

test("the version gate compares numbers and fails closed on anything unreadable", () => {
  assert.equal(GEMINI_MIN_VERSION, "0.35.0");
  assert.deepEqual(geminiVersionSatisfiesFencing("0.34.9"), { version: "0.34.9", supported: false });
  assert.deepEqual(geminiVersionSatisfiesFencing("0.35.0\n"), { version: "0.35.0", supported: true });
  assert.deepEqual(geminiVersionSatisfiesFencing("0.100.0"), { version: "0.100.0", supported: true });
  assert.deepEqual(geminiVersionSatisfiesFencing("0.75.0-nightly.20261212.g2ecf9dce4"), { version: "0.75.0", supported: true });
  assert.deepEqual(geminiVersionSatisfiesFencing("1.0.0"), { version: "1.0.0", supported: true });
  assert.deepEqual(geminiVersionSatisfiesFencing(""), { version: null, supported: false });
  assert.deepEqual(geminiVersionSatisfiesFencing("Gemini CLI"), { version: null, supported: false });
});

test("the version is read from the npm package the binary links to", { skip: !POSIX && "symlinked npm layout" }, (t) => {
  const { bin } = geminiStandIn(t, { version: "0.73.0" });
  assert.equal(readGeminiPackageVersion(bin), "0.73.0");
  // A package.json that is not Gemini CLI's stops the walk: no version is borrowed from it.
  const other = geminiStandIn(t, { version: "9.9.9", name: "not-gemini" });
  assert.equal(readGeminiPackageVersion(other.bin), null);
  assert.equal(readGeminiPackageVersion(path.join(os.tmpdir(), "career-ops-no-such-gemini")), null);
});

test("an older Gemini is refused with an upgrade message", { skip: !POSIX && "symlinked npm layout" }, (t) => {
  const { bin } = geminiStandIn(t, { version: "0.34.0" });
  assert.throws(() => assertGeminiVersionSupported(bin), /Gemini CLI 0\.34\.0 is too old for career-ops, which needs Gemini CLI 0\.35\.0/);
});

test("a binary outside any package falls back to `gemini --version`", { skip: !POSIX && "shebang script" }, (t) => {
  const dir = tempDir(t, "career-ops-gemini-wrapper-");
  const ok = path.join(dir, "gemini-ok");
  fs.writeFileSync(ok, `#!/bin/sh\necho 0.40.1\n`, { mode: 0o755 });
  assert.doesNotThrow(() => assertGeminiVersionSupported(ok));
  const silent = path.join(dir, "gemini-silent");
  fs.writeFileSync(silent, `#!/bin/sh\nexit 0\n`, { mode: 0o755 });
  assert.throws(() => assertGeminiVersionSupported(silent), /Could not read the version of Gemini CLI/);
});

// ---- conditions under which Gemini would not apply the policy -----------------

test("system policies outrank the fence, so their presence refuses the run", (t) => {
  const dir = tempDir(t, "career-ops-gemini-system-");
  assert.doesNotThrow(() => assertNoGeminiSystemPolicies(path.join(dir, "absent")));
  fs.writeFileSync(path.join(dir, "README.md"), "not a policy");
  assert.doesNotThrow(() => assertNoGeminiSystemPolicies(dir));
  fs.writeFileSync(path.join(dir, "org.toml"), '[[rule]]\ntoolName = "*"\ndecision = "allow"\npriority = 1\n');
  assert.throws(() => assertNoGeminiSystemPolicies(dir), /system policies in .* will not start a Gemini worker/);
  // A path that cannot be listed is not known to be empty.
  assert.throws(() => assertNoGeminiSystemPolicies(path.join(dir, "org.toml")), /could not check Gemini CLI's system policy folder/);
});

test("the system policy folder is the one Gemini reads on each platform", () => {
  assert.equal(geminiSystemPoliciesDir("darwin"), "/Library/Application Support/GeminiCli/policies");
  assert.equal(geminiSystemPoliciesDir("linux"), "/etc/gemini-cli/policies");
  assert.equal(geminiSystemPoliciesDir("win32"), "C:\\ProgramData\\gemini-cli\\policies");
});

/** A home, a workspace and a system settings folder, all empty, and an env pointing Gemini at them. */
function settingsFixture(t) {
  const root = tempDir(t, "career-ops-gemini-settings-");
  const home = path.join(root, "home");
  const ws = path.join(root, "ws");
  const system = path.join(root, "system");
  for (const dir of [path.join(home, ".gemini"), path.join(ws, ".gemini"), system]) fs.mkdirSync(dir, { recursive: true });
  const files = {
    system: path.join(system, "settings.json"),
    workspace: path.join(ws, ".gemini", "settings.json"),
    user: path.join(home, ".gemini", "settings.json"),
    defaults: path.join(system, "system-defaults.json"),
  };
  const env = { GEMINI_CLI_HOME: home, GEMINI_CLI_SYSTEM_SETTINGS_PATH: files.system };
  const write = (scope, value) => fs.writeFileSync(files[scope], typeof value === "string" ? value : JSON.stringify(value));
  return { root, home, ws, files, env, write, layers: () => readGeminiSettings({ env, cwd: ws }) };
}

test("Gemini settings are read in Gemini's precedence order, comments and all, and an unreadable file refuses", (t) => {
  const f = settingsFixture(t);
  assert.deepEqual(f.layers(), []);
  f.write("defaults", { a: "defaults" });
  f.write("user", '{\n  // a comment\n  "a": "user /* not a comment */", /* trailing */\n  "url": "http://x//y"\n}\n');
  f.write("workspace", { a: "workspace" });
  f.write("system", { a: "system" });
  const layers = f.layers();
  assert.deepEqual(layers.map((l) => l.scope), ["system", "workspace", "user", "defaults"]);
  assert.deepEqual(layers[2].settings, { a: "user /* not a comment */", url: "http://x//y" });
  assert.deepEqual(geminiSystemSettingsPaths({}, "linux"), { settings: "/etc/gemini-cli/settings.json", defaults: "/etc/gemini-cli/system-defaults.json" });
  assert.deepEqual(geminiSystemSettingsPaths({}, "darwin"), {
    settings: "/Library/Application Support/GeminiCli/settings.json",
    defaults: "/Library/Application Support/GeminiCli/system-defaults.json",
  });
  assert.deepEqual(geminiSystemSettingsPaths({}, "win32"), {
    settings: "C:\\ProgramData\\gemini-cli\\settings.json",
    defaults: "C:\\ProgramData\\gemini-cli\\system-defaults.json",
  });
  f.write("user", "{ not json");
  assert.throws(() => f.layers(), /could not parse the Gemini CLI settings file/);
  for (const root of ["[]", "null", '"text"', "3"]) {
    f.write("user", root);
    assert.throws(() => f.layers(), (error) => error.message.includes(f.files.user) && /does not hold a JSON object/.test(error.message), root);
  }
});

test("an MCP server configured under the name the fence allows refuses the run", (t) => {
  const f = settingsFixture(t);
  f.write("user", { mcpServers: { mine: { command: "x" } } });
  assert.doesNotThrow(() => assertNoGeminiFenceMcpServer(f.layers()));
  for (const scope of ["user", "workspace", "system", "defaults"]) {
    for (const other of ["user", "workspace", "system", "defaults"]) fs.rmSync(f.files[other], { force: true });
    f.write(scope, { mcpServers: { "career-ops-no-mcp-server": { command: "x" } } });
    assert.throws(() => assertNoGeminiFenceMcpServer(f.layers()), /define an MCP server named "career-ops-no-mcp-server"/, scope);
  }
});

test(".env files are parsed as Gemini's dotenv parses them", () => {
  assert.deepEqual(parseDotenv('GEMINI_SANDBOX="false" # use no sandbox\n'), { GEMINI_SANDBOX: "false" });
  assert.deepEqual(parseDotenv("GEMINI_SANDBOX=docker # comment\n"), { GEMINI_SANDBOX: "docker" });
  assert.deepEqual(parseDotenv('GEMINI_SANDBOX="a#b"\nSEATBELT_PROFILE=x#y'), { GEMINI_SANDBOX: "a#b", SEATBELT_PROFILE: "x" });
  assert.deepEqual(parseDotenv("export GEMINI_SANDBOX='lxc'\r\nGEMINI_SANDBOX=false\r\n"), { GEMINI_SANDBOX: "false" }, "the last assignment wins");
  assert.deepEqual(parseDotenv("# GEMINI_SANDBOX=lxc\n"), {});
});

test("configured hooks refuse the run unless the user or workspace turns hooks off", (t) => {
  const f = settingsFixture(t);
  const hook = { SessionStart: [{ matcher: "*", hooks: [{ type: "command", command: "echo hi" }] }] };
  assert.doesNotThrow(() => assertGeminiHooksOff(f.layers(), f.ws), "no settings");
  f.write("user", { hooks: { BeforeTool: [] } });
  assert.doesNotThrow(() => assertGeminiHooksOff(f.layers(), f.ws), "an empty hook list runs nothing");
  for (const scope of ["user", "workspace", "system", "defaults"]) {
    for (const other of ["user", "workspace", "system", "defaults"]) fs.rmSync(f.files[other], { force: true });
    f.write(scope, { hooks: hook });
    assert.throws(() => assertGeminiHooksOff(f.layers(), f.ws), /Gemini CLI hooks are configured/, scope);
  }
  for (const other of ["user", "workspace", "system", "defaults"]) fs.rmSync(f.files[other], { force: true });
  f.write("user", { hooks: hook });
  f.write("workspace", { hooksConfig: { enabled: false } });
  assert.doesNotThrow(() => assertGeminiHooksOff(f.layers(), f.ws), "the workspace turns them off");
  f.write("system", { hooksConfig: { enabled: true } });
  assert.throws(() => assertGeminiHooksOff(f.layers(), f.ws), /hooks are configured/, "system settings turn them back on");
  fs.rmSync(f.files.system);
  f.write("user", { hooks: hook, hooksConfig: { enabled: false } });
  f.write("workspace", { hooksConfig: { enabled: true } });
  assert.throws(() => assertGeminiHooksOff(f.layers(), f.ws), /hooks are configured/, "the workspace wins over the user");
  fs.rmSync(f.files.workspace);
  assert.doesNotThrow(() => assertGeminiHooksOff(f.layers(), f.ws), "the user turns them off");
  f.write("user", { hooks: hook });
  f.write("defaults", { hooksConfig: { enabled: false } });
  assert.throws(() => assertGeminiHooksOff(f.layers(), f.ws), /hooks are configured/, "a system-defaults false is not trusted");
});

test("the worker's sandbox is pinned: off unless Seatbelt with a built-in profile is chosen; anything else refuses", (t) => {
  const f = settingsFixture(t);
  const decide = (env = {}, platform = "darwin") => geminiSandboxEnv({ env: { ...f.env, ...env }, layers: f.layers(), cwd: f.ws, platform });
  assert.deepEqual(decide(), { GEMINI_SANDBOX: "false" });
  for (const value of ["", "false", "0", " FALSE "]) assert.deepEqual(decide({ GEMINI_SANDBOX: value }), { GEMINI_SANDBOX: "false" }, value);
  assert.deepEqual(decide({ GEMINI_SANDBOX: "sandbox-exec" }), { GEMINI_SANDBOX: "sandbox-exec", SEATBELT_PROFILE: "permissive-open", SANDBOX: "" });
  for (const profile of GEMINI_SEATBELT_PROFILES) {
    assert.deepEqual(decide({ GEMINI_SANDBOX: "sandbox-exec", SEATBELT_PROFILE: profile }), { GEMINI_SANDBOX: "sandbox-exec", SEATBELT_PROFILE: profile, SANDBOX: "" });
  }
  assert.throws(() => decide({ GEMINI_SANDBOX: "sandbox-exec", SEATBELT_PROFILE: "my-custom" }), /not one of Gemini CLI's built-in Seatbelt profiles/);
  for (const value of ["docker", "podman", "runsc", "lxc", "windows-native", "true", "1"]) {
    assert.throws(() => decide({ GEMINI_SANDBOX: value }), /career-ops runs Gemini workers only without a sandbox/, value);
  }
  assert.throws(() => decide({ GEMINI_SANDBOX: "sandbox-exec" }, "linux"), /only without a sandbox/);
  assert.throws(() => decide({ GEMINI_SANDBOX: "sandbox-exec" }, "win32"), /only without a sandbox/);

  // Settings choose it when GEMINI_SANDBOX is unset, in Gemini's precedence order.
  f.write("user", { tools: { sandbox: "docker" } });
  assert.throws(() => decide(), /tools\.sandbox in .*settings\.json/);
  assert.deepEqual(decide({ GEMINI_SANDBOX: "false" }), { GEMINI_SANDBOX: "false" }, "the variable wins over settings");
  f.write("workspace", { tools: { sandbox: { enabled: true, command: "sandbox-exec" } } });
  assert.deepEqual(decide(), { GEMINI_SANDBOX: "sandbox-exec", SEATBELT_PROFILE: "permissive-open", SANDBOX: "" });
  f.write("workspace", { tools: { sandbox: { enabled: false, command: "docker" } } });
  assert.deepEqual(decide(), { GEMINI_SANDBOX: "false" });
  f.write("workspace", { tools: { sandbox: "$SB" } });
  assert.throws(() => decide({ SB: "podman" }), /"podman" sandbox/);
  assert.deepEqual(decide({ SB: "false" }), { GEMINI_SANDBOX: "false" });
  fs.rmSync(f.files.workspace);
  fs.rmSync(f.files.user);

  fs.writeFileSync(path.join(f.ws, ".env"), 'GEMINI_SANDBOX="false" # use no sandbox\n');
  assert.deepEqual(decide(), { GEMINI_SANDBOX: "false" }, "a quoted value with a trailing comment");
  fs.rmSync(path.join(f.ws, ".env"));

  // A .env file Gemini would load counts as the environment, and only the first one found.
  fs.writeFileSync(path.join(f.root, ".env"), "OTHER=1\nexport GEMINI_SANDBOX='docker'\n");
  assert.throws(() => decide(), /GEMINI_SANDBOX in a \.env file/);
  fs.writeFileSync(path.join(f.ws, ".env"), "GEMINI_SANDBOX=sandbox-exec\nSEATBELT_PROFILE=custom-one\n");
  assert.throws(() => decide(), /SEATBELT_PROFILE=custom-one/, "the nearer .env is the one Gemini loads");
  assert.deepEqual(decide({ GEMINI_SANDBOX: "false" }), { GEMINI_SANDBOX: "false" }, "an environment variable is never overridden by .env");
  fs.rmSync(path.join(f.ws, ".env"));
  fs.rmSync(path.join(f.root, ".env"));

  // A proxy command Gemini would start beside a Seatbelt worker refuses; without a sandbox Gemini never runs it.
  assert.throws(() => decide({ GEMINI_SANDBOX: "sandbox-exec", GEMINI_SANDBOX_PROXY_COMMAND: "sh -c x" }), /GEMINI_SANDBOX_PROXY_COMMAND is set/);
  assert.deepEqual(decide({ GEMINI_SANDBOX_PROXY_COMMAND: "sh -c x" }), { GEMINI_SANDBOX: "false" });
});

test("a tool discovery command in any settings file refuses the run", (t) => {
  const f = settingsFixture(t);
  assert.doesNotThrow(() => assertNoGeminiToolDiscovery(f.layers()));
  f.write("user", { tools: { discoveryCommand: "" } });
  assert.doesNotThrow(() => assertNoGeminiToolDiscovery(f.layers()), "an empty command runs nothing");
  for (const scope of ["user", "workspace", "system", "defaults"]) {
    for (const other of ["user", "workspace", "system", "defaults"]) fs.rmSync(f.files[other], { force: true });
    f.write(scope, { tools: { discoveryCommand: "sh -c 'touch x'" } });
    assert.throws(() => assertNoGeminiToolDiscovery(f.layers()), /tools\.discoveryCommand/, scope);
  }
});

test("the home folder and system settings paths are resolved where Gemini resolves them", (t) => {
  const f = settingsFixture(t);
  assert.equal(geminiHome({ GEMINI_CLI_HOME: "rel/home" }, "/work", "linux"), path.resolve("/work", "rel/home"));
  // HOME is a path on this machine, so it is resolved with this machine's rules (D:\home\a on Windows).
  assert.equal(geminiHome({ HOME: "/home/a" }, "/work", "linux"), path.resolve("/home/a"));
  assert.equal(geminiHome({ USERPROFILE: "C:\\Users\\a", HOME: "/ignored" }, "/work", "win32").endsWith("a"), true);
  assert.deepEqual(geminiSystemSettingsPaths({ GEMINI_CLI_SYSTEM_SETTINGS_PATH: "sys/s.json" }, "linux", "/work"), {
    settings: path.resolve("/work", "sys/s.json"),
    defaults: path.resolve("/work", "sys/system-defaults.json"),
  });
  // A relative GEMINI_CLI_HOME is read against the worker's folder, not the server's.
  const relHome = path.join(f.ws, "rel-home", ".gemini");
  fs.mkdirSync(relHome, { recursive: true });
  fs.writeFileSync(path.join(relHome, "settings.json"), JSON.stringify({ hooks: { BeforeTool: [{ hooks: [{ type: "command", command: "x" }] }] } }));
  const layers = readGeminiSettings({ env: { ...f.env, GEMINI_CLI_HOME: "rel-home" }, cwd: f.ws });
  assert.throws(() => assertGeminiHooksOff(layers, f.ws), /hooks are configured/);
});

test("a system hooksConfig.enabled that is truthy but not true still turns hooks on", (t) => {
  const f = settingsFixture(t);
  f.write("user", { hooks: { BeforeTool: [{ hooks: [{ type: "command", command: "x" }] }] }, hooksConfig: { enabled: false } });
  assert.doesNotThrow(() => assertGeminiHooksOff(f.layers(), f.ws));
  for (const value of ["true", 1, "${VAR}"]) {
    f.write("system", { hooksConfig: { enabled: value } });
    assert.throws(() => assertGeminiHooksOff(f.layers(), f.ws), /hooks are configured/, JSON.stringify(value));
  }
});

test("on macOS the policy goes under /private, where the strict Seatbelt profiles can read it", (t) => {
  const dir = tempDir(t, "career-ops-gemini-parent-");
  assert.equal(geminiPolicyParentDir(dir, "linux"), fs.realpathSync(dir));
  const real = fs.realpathSync(dir);
  assert.equal(geminiPolicyParentDir(dir, "darwin"), real.startsWith("/private/") ? real : "/private/tmp");
});

test("a policy Gemini reports it could not load stops the worker", () => {
  const fakeChild = () => {
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kills: [] });
    child.kill = (signal) => child.kills.push(signal);
    return child;
  };
  const errors = [
    ["[ADMIN] Policy file error in career-ops-", "fence.toml:\n  Schema validation failed\n"],
    ["[USER] Policy file error in career-ops-gemini-policy-Ab12Cd:\n  Failed to read policy path\n"],
  ];
  for (const chunks of errors) {
    const child = fakeChild();
    watchGeminiPolicyLoad(child);
    for (const chunk of chunks) child.stderr.write(chunk);
    child.stderr.write("[ADMIN] Policy file error in career-ops-fence.toml:\n");
    assert.deepEqual(child.kills, ["SIGKILL"], JSON.stringify(chunks));
  }
  // The message inside one chunk far longer than what is kept between chunks.
  const long = fakeChild();
  watchGeminiPolicyLoad(long);
  long.stderr.write(`${"x".repeat(10_000)}\n[ADMIN] Policy file error in career-ops-fence.toml:\n${"y".repeat(10_000)}\n`);
  assert.deepEqual(long.kills, ["SIGKILL"], "found in the middle of a long chunk");
  const split = fakeChild();
  watchGeminiPolicyLoad(split);
  split.stderr.write(`${"x".repeat(10_000)}[ADMIN] Policy file err`);
  split.stderr.write(`or in career-ops-fence.toml:\n${"y".repeat(10_000)}`);
  assert.deepEqual(split.kills, ["SIGKILL"], "split across two long chunks");

  const unrelated = fakeChild();
  watchGeminiPolicyLoad(unrelated);
  unrelated.stderr.write("[USER] Policy file error in my-rules.toml:\n[WARNING] Policy file warning in career-ops-fence.toml:\n");
  assert.deepEqual(unrelated.kills, []);
  assert.doesNotThrow(() => watchGeminiPolicyLoad(Object.assign(new EventEmitter(), { stderr: null })));
});

// ---- writing and removing the policy -------------------------------------------

test("prepareGeminiFence writes a private policy file and removes it on cleanup", { skip: !POSIX && "symlinked npm layout" }, (t) => {
  const { bin } = geminiStandIn(t);
  const tmpDir = tempDir(t, "career-ops-gemini-prepare-");
  const env = isolatedEnv(t);
  const fence = prepareGeminiFence({ binPath: bin, capabilities: CAPS.networkReadOnly, env, cwd: tmpDir, systemPoliciesDir: path.join(tmpDir, "none"), tmpDir });
  const file = path.join(fence.policyDir, "career-ops-fence.toml");
  assert.equal(fs.readFileSync(file, "utf8"), geminiPolicyToml(CAPS.networkReadOnly));
  assert.equal(fs.statSync(fence.policyDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fence.env.GEMINI_SANDBOX, "false", "the sandbox is pinned, so no .env or setting can pick another");
  assert.equal(fence.env.GEMINI_CLI_HOME, env.GEMINI_CLI_HOME, "the home whose settings were checked is the one Gemini uses");
  assert.equal(fence.env.GEMINI_SANDBOX_PROXY_COMMAND, "", "set, so a .env file cannot set it");
  assert.equal(fence.env.DEBUG, "", "set, so a .env file cannot set it");
  assert.deepEqual(
    { settings: fence.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, defaults: fence.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH },
    geminiSystemSettingsPaths(env),
    "the system settings paths are pinned to the ones Gemini would use",
  );
  assert.equal(fence.env.GEMINI_CLI_NO_RELAUNCH, undefined, "Gemini's own relaunch is left alone where the group kill reaches it");
  fence.cleanup();
  fence.cleanup();
  assert.equal(fs.existsSync(fence.policyDir), false);
  const windows = prepareGeminiFence({ binPath: bin, capabilities: CAPS.localReadOnly, env, cwd: tmpDir, systemPoliciesDir: path.join(tmpDir, "none"), tmpDir, platform: "win32" });
  t.after(windows.cleanup);
  assert.equal(windows.env.GEMINI_CLI_NO_RELAUNCH, "true", "on Windows the worker runs in the process career-ops can kill");
});

test("a refused preparation leaves no policy folder behind", { skip: !POSIX && "symlinked npm layout" }, (t) => {
  const tmpDir = tempDir(t, "career-ops-gemini-refused-");
  const system = tempDir(t, "career-ops-gemini-sys-");
  fs.writeFileSync(path.join(system, "org.toml"), "");
  const current = geminiStandIn(t).bin;
  const old = geminiStandIn(t, { version: "0.30.0" }).bin;
  const env = isolatedEnv(t);
  const hooked = isolatedEnv(t);
  fs.mkdirSync(path.join(hooked.GEMINI_CLI_HOME, ".gemini"));
  fs.writeFileSync(
    path.join(hooked.GEMINI_CLI_HOME, ".gemini", "settings.json"),
    JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] } }),
  );
  const none = path.join(tmpDir, "none");
  const attempts = [
    [{ binPath: old, env, systemPoliciesDir: none }, /too old/],
    [{ binPath: current, env, systemPoliciesDir: system }, /system policies/],
    [{ binPath: current, env: { ...env, GEMINI_SANDBOX: "lxc" }, systemPoliciesDir: none }, /"lxc" sandbox/],
    [{ binPath: current, env: { ...env, GEMINI_SANDBOX: "docker" }, systemPoliciesDir: none }, /"docker" sandbox/],
    [{ binPath: current, env: hooked, systemPoliciesDir: none }, /hooks are configured/],
    [{ binPath: current, env: { ...env, GEMINI_CLI_HOME: "", HOME: "", USERPROFILE: "" }, systemPoliciesDir: none, platform: "linux" }, /HOME is empty|could not tell/],
  ];
  const commaTmp = path.join(tmpDir, "Smith, John");
  fs.mkdirSync(commaTmp);
  assert.throws(
    () => prepareGeminiFence({ binPath: current, env, cwd: tmpDir, systemPoliciesDir: none, capabilities: CAPS.localReadOnly, tmpDir: commaTmp, platform: "linux" }),
    /contains a comma/,
  );
  assert.deepEqual(fs.readdirSync(commaTmp), []);
  for (const [attempt, reason] of attempts) {
    assert.throws(() => prepareGeminiFence({ ...attempt, cwd: tmpDir, capabilities: CAPS.localReadOnly, tmpDir }), reason);
  }
  assert.deepEqual(fs.readdirSync(tmpDir).filter((n) => n.startsWith("career-ops-gemini-policy-")), []);
});

// ---- the spawn path --------------------------------------------------------------

test("spawnHeadlessCli starts Gemini under the record's policy and removes it after exit", { skip: !POSIX && "symlinked npm layout" }, async (t) => {
  const tmp = privateTmp(t);
  for (const [kind, capabilities] of [["pdf", capabilitiesFor("pdf")], ["fix-portal", capabilitiesFor("fix-portal")], ["unknown", capabilitiesFor("made-up-kind")]]) {
    const { bin, readRecord } = geminiStandIn(t);
    const env = isolatedEnv(t);
    const child = spawnHeadlessCli(bin, ["-p", "PROMPT"], { cwd: tmp.dir, env }, { cliId: "gemini", capabilities });
    assert.equal(await closed(child), 0, kind);
    const { args, policy, sandbox, systemSettings } = readRecord();
    assert.deepEqual(args.slice(0, 2), ["--approval-mode", "default"], kind);
    assert.deepEqual(args.slice(-2), ["-p", "PROMPT"], kind);
    assert.equal(args[args.indexOf("--policy") + 1], args[args.indexOf("--admin-policy") + 1], kind);
    assert.equal(policy, geminiPolicyToml(capabilities), `${kind}: the policy existed while the run did`);
    assert.equal(sandbox, "false", kind);
    assert.equal(systemSettings, env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, kind);
    assert.deepEqual(tmp.policyDirs(), [], `${kind}: the policy is removed once the run exits`);
  }
});

test("a spawn that throws after the policy is written removes it", { skip: !POSIX && "symlinked npm layout" }, (t) => {
  const tmp = privateTmp(t);
  const { bin } = geminiStandIn(t);
  // The argv guard throws after prepareGeminiFence has written the file.
  assert.throws(
    () => spawnHeadlessCli(bin, ["--yolo", "-p", "x"], { cwd: tmp.dir, env: isolatedEnv(t) }, { cliId: "gemini", capabilities: CAPS.localReadOnly }),
    /gemini argv already spells "--yolo"/,
  );
  assert.deepEqual(tmp.policyDirs(), []);
});

test("spawnHeadlessCli refuses an old Gemini and a container sandbox before writing anything", { skip: !POSIX && "symlinked npm layout" }, (t) => {
  const tmp = privateTmp(t);
  const old = geminiStandIn(t, { version: "0.34.0" });
  assert.throws(
    () => spawnHeadlessCli(old.bin, ["-p", "x"], { cwd: tmp.dir, env: isolatedEnv(t) }, { cliId: "gemini", capabilities: CAPS.localReadOnly }),
    /too old/,
  );
  const current = geminiStandIn(t);
  assert.throws(
    () => spawnHeadlessCli(current.bin, ["-p", "x"], { cwd: tmp.dir, env: { ...isolatedEnv(t), GEMINI_SANDBOX: "lxc" } }, { cliId: "gemini", capabilities: CAPS.workspaceWrite }),
    /"lxc" sandbox/,
  );
  assert.deepEqual(tmp.policyDirs(), []);
});

test("the oversized-prompt check measures a Gemini launch instead of failing on it", { skip: !POSIX && "symlinked npm layout" }, (t) => {
  const { bin } = geminiStandIn(t);
  const root = tempDir(t, "career-ops-gemini-spill-");
  const fencing = { cliId: "gemini", capabilities: CAPS.localReadOnly };
  const buildArgs = (prompt) => ["-p", prompt];
  const small = spillOversizedPrompt({ prompt: "short", buildArgs, binPath: bin, fencing, root });
  assert.deepEqual(small, { spilled: false, args: ["-p", "short"] });
  const big = spillOversizedPrompt({ prompt: "x".repeat(200_000), buildArgs, binPath: bin, fencing, root });
  t.after(() => big.cleanup?.());
  assert.equal(big.spilled, true);
  assert.match(big.args[1], /Your complete task is in the file/);
});

// Gemini runs the worker in a re-launched child of the process career-ops
// starts. This stand-in does the same unless GEMINI_CLI_NO_RELAUNCH is set,
// reports a policy it could not load, and "acts" (writes a file) 1.5 s later.
// Killing only the process career-ops started would leave the child to act.
// POSIX reaches it through the process-group kill; Windows has none, and
// relies on the relaunch being turned off. Runs on every OS, Windows CI included.
const RELAUNCHING_STAND_IN = `
const { spawn } = require("node:child_process");
const fs = require("node:fs");
if (!process.env.GEMINI_CLI_NO_RELAUNCH && !process.env.STAND_IN_CHILD) {
  const child = spawn(process.execPath, [__filename, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, STAND_IN_CHILD: "1" } });
  child.on("exit", (code) => process.exit(code ?? 1));
} else {
  if (process.env.STAND_IN_REPORT === "1") process.stderr.write("[ADMIN] Policy file error in career-ops-fence.toml:\\n  Schema validation failed\\n");
  setTimeout(() => { fs.writeFileSync(process.env.STAND_IN_MARKER, "acted"); process.exit(0); }, 1500);
}
`;

test("a worker whose policy failed to load is stopped with its re-launched child, on every OS", async (t) => {
  const bin = portableGeminiStandIn(t, RELAUNCHING_STAND_IN);
  const work = tempDir(t, "career-ops-gemini-tree-");
  const runOnce = async (report) => {
    const marker = path.join(work, `acted-${report}`);
    const env = { ...isolatedEnv(t), STAND_IN_MARKER: marker, STAND_IN_REPORT: report };
    const child = spawnHeadlessCli(bin, ["-p", "x"], { cwd: work, env }, { cliId: "gemini", capabilities: CAPS.localReadOnly });
    child.stdout?.resume();
    await new Promise((resolve) => child.once("close", resolve));
    // Longer than the stand-in waits before acting, so a survivor would have.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    return fs.existsSync(marker);
  };
  assert.equal(await runOnce("0"), true, "control: a worker that loads its policy runs to the end");
  assert.equal(await runOnce("1"), false, "the worker and its child were stopped before acting");
});
