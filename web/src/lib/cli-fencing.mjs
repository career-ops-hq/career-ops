// @ts-check
/**
 * cli-fencing.mjs — translate a worker's capabilities into ONE CLI's permission
 * vocabulary, at the single spawn boundary (#2507).
 *
 * Before this, only Claude was fenced: /api/run spelled its tool flags via
 * claudeCliArgs and every other CLI got a bare `spec.args(prompt)`. That is not a
 * CLI breaking a rule — it is a CLI entering where the rule does not exist, which
 * is why clis.ts's header calls a blanket auto-approve flag "entering where the
 * rule does not exist" rather than a violation. This module is that rule, applied
 * to whichever runtime the user picked.
 *
 * It is invoked from spawnHeadlessCli, not from the routes, for the reason that
 * file already states about closing stdin: it is the only spawn path, "so the fix
 * can't drift". A per-route fix has drifted here once already.
 *
 * FENCERS is the ONE table. Membership in it is the whole answer to "can this
 * runtime be restricted" — there is no second list to keep in step, and an
 * unlisted CLI fails closed (unfenced, reported as such) without anyone having to
 * remember to declare it.
 *
 * That is also why #2361's inline Codex sandbox — approval policy, `--sandbox
 * read-only` and `--search`, spelled in the AI-search route — lives here now
 * rather than there. Two paths that sandbox the same runtime cannot be kept in
 * agreement by review; fenceCodexArgs REFUSES an argv that spells its own, so a
 * second path is a failure rather than a divergence. What that route keeps is
 * everything that is not permission: its temp workspace, `--ephemeral`, and
 * reading the answer from `--output-last-message` instead of a stdout that
 * echoes the whole prompt.
 *
 * Reporting is deliberately honest rather than optimistic. fencingReport() grades
 * a run full / partial / none so it can say what actually applied, instead of a
 * boolean that reads the same whether a runtime is sandboxed, only half-sandboxed,
 * or not sandboxed at all.
 */

import { verifyClaudeArgs } from "./claude-invocation.mjs";

/** Codex sandbox policies, in the spelling `sandbox_mode` accepts. */
const CODEX_READ_ONLY = "read-only";
const CODEX_WORKSPACE_WRITE = "workspace-write";

const WRITE_REFUSED_CLIS = new Set(["hermes", "kimi"]);
const KIND_REFUSED_CLIS = new Map([["kimi", new Set(["pdf"])]]);

/**
 * Refuse Hermes and Kimi for workers that write. This is a check by name, outside
 * FENCERS, and it covers those two alone: every other runtime passes, including the
 * ones absent from FENCERS, which still run write-capable workers with their default
 * access (fencingReport reports them as unfenced). Both are limited to workers
 * whose capability record has `writes: false` because career-ops has no verified
 * way to translate that record into their own approval/sandbox controls, and
 * `kimi -p` approves file writes and shell commands without asking. Kimi is also
 * refused for `pdf`, which lost Bash in #2172 and must never regain it.
 *
 * @param {string} cliId
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @param {string} [kind]
 * @returns {boolean}
 */
export function isCliAllowedForCapabilities(cliId, { writes }, kind) {
  if (writes && WRITE_REFUSED_CLIS.has(cliId)) return false;
  return kind === undefined || !KIND_REFUSED_CLIS.get(cliId)?.has(kind);
}


/**
 * Pick the Codex sandbox policy for a capability record.
 *
 * Note it is `network: "fetch"` — not web access as such — that forces
 * workspace-write. Measured on codex-cli 0.146.0 (macOS, 2026-08-20) under this
 * module's own read-only argv: a model-run `curl https://example.com` returned
 * "could not resolve host", and `echo hi > ./probe.txt` returned "operation not
 * permitted" — the sandbox governs the commands the MODEL runs, and blocks them
 * at DNS. The escape hatch is `sandbox_workspace_write.network_access`, which —
 * as its name says — only applies to workspace-write. There is no
 * read-only-plus-network policy to ask for;
 * `sandbox_workspace_write.writable_roots=[]` was also tried and does NOT remove
 * write access (the probe still wrote successfully). So a worker that must be
 * able to retrieve ANY url it is handed gets a writable workspace it never uses,
 * because the alternative is a worker whose fallback fetch cannot run at all.
 *
 * A `"search"` worker does not pay that price. Its web access comes from
 * `--search` (below), which the model calls server-side: in the same probe it
 * opened https://example.com and quoted the page while the sandbox stayed
 * read-only. That is the configuration #2361 shipped for AI search, and this must
 * keep producing it. Do NOT collapse the two back into one boolean: one direction
 * silently un-sandboxes AI search, the other silently strands every worker whose
 * posting the native tool cannot reach, and nothing in the type system will tell
 * you either happened.
 *
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @returns {string}
 */
function codexSandboxMode({ writes, network }) {
  return writes || network === "fetch" ? CODEX_WORKSPACE_WRITE : CODEX_READ_ONLY;
}

/**
 * Codex fencing flags that must precede the `exec` subcommand.
 *
 * `--ask-for-approval` and `--search` are global options on codex-cli 0.146.0 —
 * neither appears in `codex exec --help` — so they are not interchangeable with
 * the exec-scoped flags below and cannot share an insertion point.
 *
 * `never` is what makes the sandbox a fence rather than a prompt: without it a
 * blocked command can be escalated by approval, which a headless run has nobody
 * to give. `--search` is the web access itself, granted to any record that
 * declares web at all — it is the model's own tool, executed server-side, and is
 * the only web mechanism a `read-only` worker has.
 *
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @returns {string[]}
 */
function codexGlobalFencingFlags({ network }) {
  return ["--ask-for-approval", "never", ...(network ? ["--search"] : [])];
}

/**
 * Codex fencing flags that belong after the `exec` subcommand.
 *
 * `-c key=value` rather than `-s <mode>`: verified 2026-08-15 that `-c
 * sandbox_mode=…` overrides a config.toml setting `sandbox_mode =
 * "danger-full-access"` (codex doctor then reports the filesystem and network
 * sandboxes as restricted). `-s`'s precedence over user config could not be
 * verified the same way, and most of career-ops' Codex call sites do not pass
 * --ignore-user-config (AI search is the one that does), so an unproven override
 * would leave the fence defeatable by any user who had set that key for other
 * work. Using `-c` for the mode also matches the network key, so the fencing
 * speaks one language.
 *
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @returns {string[]}
 */
function codexExecFencingFlags(capabilities) {
  const mode = codexSandboxMode(capabilities);
  const flags = ["-c", `sandbox_mode=${mode}`];
  if (mode === CODEX_WORKSPACE_WRITE && capabilities.network === "fetch") {
    flags.push("-c", "sandbox_workspace_write.network_access=true");
  }
  return flags;
}

/**
 * Argv tokens that mean "somebody already decided this run's permissions".
 *
 * Not a style rule. #2361 landed an inline sandbox in the AI-search route while
 * this module was being written, and for two days the repo had two Codex
 * sandboxing paths that no test could see disagreeing. Refusing an argv that
 * already spells one of these makes "there is exactly one path" a failure a
 * caller hits immediately, instead of a claim in a comment.
 */
const CODEX_PERMISSION_TOKENS = Object.freeze([
  "-s",
  "--sandbox",
  "--ask-for-approval",
  "--search",
  "--dangerously-bypass-approvals-and-sandbox",
  "--yolo",
  "--approve-for-me",
  "--not-so-yolo",
  "--full-auto",
]);

/**
 * `-c` keys that change sandbox, approval, or web-access policy.
 *
 * Written as bare keys. The comparison below splits the payload on its first
 * `=` and trims, so the boundary a trailing `=` used to stand in for is now
 * supplied by the split — and matching survives the spacing codex tolerates.
 * A key ending in `.` is a dotted PREFIX: every setting under it is policy.
 */
const CODEX_PERMISSION_CONFIG_KEYS = Object.freeze([
  "sandbox_mode",
  "sandbox_workspace_write.",
  "approval_policy",
  "web_search",
  "features.web_search_request",
]);

/**
 * Does this `-c` payload set one of the policy keys above?
 *
 * Codex trims a config key before applying it, so `sandbox_mode =
 * danger-full-access` is the same override as `sandbox_mode=danger-full-access`
 * — and a `startsWith("sandbox_mode=")` check saw neither the space nor the
 * override. That is not a parsing nicety: verified on codex-cli 0.146.0 that
 * the spaced form is APPLIED, by running a fenced-looking exec that carried it
 * and watching the model's `echo hi > ./probe.txt` succeed. The sandbox was
 * off, and this guard had waved the argv through.
 *
 * @param {string} payload - A `key=value` config override, flag already stripped.
 * @returns {boolean}
 */
function setsCodexPermissionKey(payload) {
  const key = payload.split("=")[0].trim();
  return CODEX_PERMISSION_CONFIG_KEYS.some((policyKey) =>
    policyKey.endsWith(".") ? key.startsWith(policyKey) : key === policyKey,
  );
}

/**
 * Strip a config option's own flag from a token, leaving the `key=value` payload.
 *
 * A `-c` payload usually arrives as its own argv element (`["-c",
 * "sandbox_mode=…"]`), but codex also accepts it attached — `-csandbox_mode=…`
 * and `--config=sandbox_mode=…`, both verified to exit 0 on 0.146.0. Those forms
 * put the key somewhere the payload check would never look, which is the same
 * miss the equals form was for option names.
 *
 * Returns the token unchanged when it is not a config option, so an unrelated
 * key (`-cmodel=o3`) is examined and then found harmless by the key list rather
 * than being refused for using `-c` at all.
 *
 * @param {string} arg
 * @returns {string}
 */
function codexConfigPayload(arg) {
  if (arg.startsWith("--config=")) return arg.slice("--config=".length);
  if (arg.startsWith("-c") && arg.length > 2) return arg.slice(2);
  return arg;
}

/**
 * Refuse an argv whose caller already fenced it.
 *
 * Scans everything but the LAST element: both Codex argv builders keep the prompt
 * last and positional, and the prompt is user/mode text that may legitimately
 * contain any of these strings. That is the same assumption the insertion below
 * makes, stated once here.
 *
 * Matches on the option NAME, before any `=`. Codex takes both spellings —
 * verified on 0.146.0 that `--sandbox=read-only` and `--ask-for-approval=never`
 * are accepted exactly as their space-separated forms are — so a whole-token
 * comparison would wave the equals form straight through and then splice a
 * second, contradicting sandbox policy in beside it.
 *
 * The split is applied to every token rather than only to the options that take
 * a value. `--search=true` is malformed (codex exits 2 on it) and gets refused
 * here with a message naming `--search`, which is close enough to the truth for
 * an argv that could not have run; knowing which flags accept values would mean
 * keeping a second table in step with codex's own, and a second table is the
 * failure mode this module exists to remove.
 *
 * @param {string[]} args
 */
function assertCodexArgvUnfenced(args) {
  const spelled = args
    .slice(0, -1)
    .find(
      (arg) =>
        CODEX_PERMISSION_TOKENS.includes(arg.split("=")[0]) ||
        (arg.startsWith("-s") && arg.length > 2) ||
        // The payload, not the split option name: a `-c` value IS `key=value`,
        // so its key is what precedes the `=` that the check above strips.
        setsCodexPermissionKey(codexConfigPayload(arg)),
    );
  if (spelled !== undefined) {
    throw new Error(
      `cli-fencing: codex argv already spells ${JSON.stringify(spelled)}. ` +
        "Permission belongs to the capability record, not the call site — declare it in worker-capabilities.mjs.",
    );
  }
}

/**
 * Insert Codex's fencing flags into an already-built argv.
 *
 * The subcommand, not index 0, is the anchor. Callers legitimately put global
 * options before `exec` (AI search does, because `--output-last-message` needs
 * `--ephemeral` and a temp workspace around it), so the earlier
 * `args[0] === "exec"` rule described no real argv once #2361 landed. Global
 * flags go immediately before the subcommand, exec-scoped ones immediately
 * after: both then sit ahead of anything that could be read as the prompt, which
 * the builders keep last and positional.
 *
 * Throws rather than guesses if there is no subcommand to anchor to, or if
 * nothing follows it. Splicing flags into a command line this function does not
 * recognize could silently produce a run that looks fenced and is not — the exact
 * failure `enforced` exists to prevent.
 *
 * @param {string[]} args
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @returns {string[]}
 */
function fenceCodexArgs(args, capabilities) {
  assertCodexArgvUnfenced(args);
  const exec = args.indexOf("exec");
  if (exec === -1 || exec === args.length - 1) {
    throw new Error(
      `cli-fencing: codex argv must contain an "exec" subcommand followed by a prompt, got ${JSON.stringify(args)}. ` +
        "Sandbox flags have no known-safe insertion point in this argv shape.",
    );
  }
  return [
    ...args.slice(0, exec),
    ...codexGlobalFencingFlags(capabilities),
    "exec",
    ...codexExecFencingFlags(capabilities),
    ...args.slice(exec + 1),
  ];
}

/**
 * What a `codex` binary must document for the flags above to mean anything.
 *
 * Exported as DATA so the capability probe (cli-fencing-probe.mjs) asserts the
 * flags this module actually emits. #2361's probe lived in the route and checked
 * `--sandbox`, while the fencer had already moved to `-c sandbox_mode=`; a probe
 * that verifies a different command line than the one that ships is a fail-closed
 * gate guarding the wrong door.
 *
 * `read-only`/`workspace-write` are the values `-s` lists, and are checked as
 * evidence that this build has the sandbox policies `sandbox_mode` selects —
 * `--config` alone proves only that overrides are accepted, not that these modes
 * exist.
 */
export const CODEX_REQUIRED_GLOBAL_FLAGS = Object.freeze(["--ask-for-approval", "--search", "--config"]);

/** @see CODEX_REQUIRED_GLOBAL_FLAGS */
export const CODEX_REQUIRED_EXEC_FLAGS = Object.freeze([
  "--config",
  "--sandbox",
  CODEX_READ_ONLY,
  CODEX_WORKSPACE_WRITE,
]);

/**
 * Pi's built-in tools that only read. Pi has no sandbox; its permission
 * mechanism is which tools the model is given, the same axis Claude's allow/deny
 * lists use. `--tools` with plain names REPLACES the default selection (read,
 * bash, edit, write), and Pi filters built-in, extension and custom tools against
 * it when it registers them, so an extension cannot activate one the list drops.
 * Read from earendil-works/pi `agent-session.ts` (`_isAllowedTool`) at v1.5.2.
 */
const PI_READ_TOOLS = Object.freeze(["read", "grep", "find", "ls"]);

/**
 * Pi has no web tool of its own: a worker that has to reach the web does it with
 * `curl` through `bash`. Granting bash is what makes the run partial (see
 * fencingReport), because the same shell can write anywhere the user can.
 */
const PI_SHELL_READ_TOOLS = Object.freeze(["read", "bash", "grep", "find", "ls"]);

/**
 * `--tools` does NOT remove MCP tools on Pi 1.0.4+. It keeps them registered for
 * codemode and tool_search unless an allowlist entry starts with `mcp__`, and an
 * MCP server can supply a write tool. Pi's own docs name `--exclude-tools
 * 'mcp__*'` (or `--no-mcp`) as the way to remove them. The exclusion is used
 * rather than `--no-mcp` because it parses on every Pi the web runs (PI_MIN_VERSION
 * and later): from 0.99.0 to 1.0.3 `--tools` already removed MCP
 * tools, and before 0.99.0 Pi had no built-in MCP, so the pattern matches nothing
 * there. `--no-mcp` exists only from 1.0.4, and an older Pi exits on it with
 * "Unknown option".
 */
const PI_MCP_EXCLUSION = "mcp__*";

/**
 * Keep the folder untrusted for this run, even when the user saved a `/trust`
 * for it or set `defaultProjectTrust: always`. A trusted folder loads its
 * project-local extensions, packages and settings, and an extension's own code
 * runs with the user's full access, outside any tool allowlist. Matches the
 * headless Pi command docs/SUPPORTED_CLIS.md gives after #7169. Pi added the
 * flag in 0.79.0; see PI_MIN_VERSION for why the web needs 0.79.1.
 */
const PI_NO_PROJECT_TRUST = "--no-approve";

/**
 * The oldest Pi the web runs. spawnHeadlessCli refuses an older binary before it
 * starts a worker, using `pi --version` (cli-fencing-probe.mjs), which exits
 * before Pi loads any project files.
 *
 * - Before 0.79.0, Pi has no project trust and no `--no-approve`. It loads the
 *   folder's `.pi/extensions` on every run, and it rejects the unknown flag only
 *   after loading them (checked at v0.78.0: `resourceLoader.reload()` runs
 *   before the unknown-flag check), so a project extension's code would run
 *   before the run failed.
 * - 0.79.0 skips AGENTS.md in an untrusted folder (`loadProjectContextFiles`
 *   has a trust gate there and not at 0.79.1), so a `--no-approve` worker would
 *   lose the project's instructions.
 *
 * Exported as DATA, like the Codex flag lists, so the probe checks the version
 * this module's flags need.
 */
export const PI_MIN_VERSION = "0.79.1";

/**
 * Pi options that select tools or trust project files, i.e. options that decide
 * this run's permissions. Short and long spellings both, from Pi's `args.ts`.
 * The trust options are here because trusting the project loads project-local
 * extensions and settings (see PI_NO_PROJECT_TRUST).
 */
const PI_PERMISSION_TOKENS = Object.freeze([
  "--tools",
  "-t",
  "--exclude-tools",
  "-xt",
  "--no-tools",
  "-nt",
  "--no-builtin-tools",
  "-nbt",
  "--no-mcp",
  "--approve",
  "-a",
  "--no-approve",
  "-na",
]);

/**
 * Refuse a Pi argv whose caller already chose its tools.
 *
 * Same contract as assertCodexArgvUnfenced: the prompt is the last element and
 * is not scanned, and an option is matched by its name before any `=`.
 *
 * @param {string[]} args
 */
function assertPiArgvUnfenced(args) {
  const spelled = args.slice(0, -1).find((arg) => PI_PERMISSION_TOKENS.includes(arg.split("=")[0]));
  if (spelled !== undefined) {
    throw new Error(
      `cli-fencing: pi argv already spells ${JSON.stringify(spelled)}. ` +
        "Permission belongs to the capability record, not the call site — declare it in worker-capabilities.mjs.",
    );
  }
}

/**
 * Restrict Pi to the tools a capability record allows.
 *
 * A worker that does not write gets a `--tools` allowlist without `edit` or
 * `write`, plus `--exclude-tools 'mcp__*'` and `--no-approve`. It gets `bash` only when it needs
 * the web, since `bash` is Pi's only way there. So `pdf` (#2172) runs on read,
 * grep, find and ls alone. A writing worker keeps Pi's default tools: its record
 * grants writes and fetches, which is what those tools give.
 *
 * Global extensions (`~/.pi/agent/extensions`) still load, and their tools are
 * filtered by the same allowlist. One that registers its own tool under an
 * allowed name, such as `read`, is code the user installed for every Pi run, as
 * Claude's fenced runs still load the user's own settings and hooks. The fence
 * restricts what the model is handed, not the user's own setup.
 *
 * The flags go first. Pi's `-p` takes the element after it as the prompt, so
 * nothing may be spliced between `-p` and the prompt.
 *
 * @param {string[]} args
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @returns {string[]}
 */
function fencePiArgs(args, { writes, network }) {
  assertPiArgvUnfenced(args);
  if (writes) return args;
  const tools = network ? PI_SHELL_READ_TOOLS : PI_READ_TOOLS;
  return ["--tools", tools.join(","), "--exclude-tools", PI_MCP_EXCLUSION, PI_NO_PROJECT_TRUST, ...args];
}

/**
 * Gemini CLI's permission mechanism is its policy engine: TOML rules that
 * decide, per tool call, allow / deny / ask. It is a tool fence like Claude's
 * allow/deny lists, not an OS sandbox. Gemini's own `--sandbox` is a separate,
 * optional layer, and under its default macOS profile a model-run write to the
 * project folder still succeeds, so it is not what makes a worker read-only.
 *
 * Rules are ranked by tier, then priority: default < extension < workspace <
 * user < admin. Each tier adds its whole number to `priority / 1000`, so a
 * priority-999 user rule ranks 4.999, above every settings-derived rule
 * (`tools.allowed`, trusted or allowed MCP servers, `tools.exclude`: all 4.1 to
 * 4.9). The fence is passed as BOTH `--policy` and `--admin-policy`, with the
 * same directory:
 *
 * - `--policy` replaces the user's own `~/.gemini/policies` for this run,
 *   instead of adding to it, so a user policy cannot rank alongside the fence.
 * - `--admin-policy` replaces `adminPolicyPaths` from settings.json, which
 *   would otherwise load at tier 5, above anything `--policy` can reach. When
 *   nothing else claims the admin tier, the fence takes it.
 * - When the machine has system policies (see GEMINI_SYSTEM_POLICIES_DIRS),
 *   Gemini ignores `--admin-policy` and those policies outrank the fence.
 *   gemini-fence.mjs refuses to start in that case.
 *
 * Measured on Gemini CLI 0.73.0 and 0.35.0 (macOS, 2026-12-12) with scripted
 * model turns (`--fake-responses`) in temporary directories. Under this policy
 * a read-only worker could not write through `write_file`, `replace`, a shell
 * redirect or a trusted MCP server's tool. That held with each of these set
 * against it: `tools.allowed` in user or workspace settings, an allow-all user
 * policy, an allow-all workspace policy, `adminPolicyPaths` pointing at an
 * allow-all policy, and an explicit `--approval-mode yolo`. Without the fence,
 * `tools.allowed` and a trusted MCP server each let a bare `gemini -p` write.
 * web/tests/lib/gemini-cli-runtime.test.mjs repeats the core of that wherever
 * a gemini binary is installed.
 */

/** Built-in tools that only read the workspace. */
const GEMINI_READ_TOOLS = Object.freeze(["read_file", "read_many_files", "list_directory", "glob", "grep_search"]);

/**
 * `google_web_search` asks the Gemini API to ground an answer in Google Search.
 * The search runs at Google, not on this machine, the same arrangement as
 * Codex's `--search`, so it is what a search-only worker gets.
 */
const GEMINI_SEARCH_TOOLS = Object.freeze(["google_web_search"]);

/**
 * `web_fetch` retrieves a url it is handed. It reads; it has no way to write a
 * file, so unlike Codex a fetching worker keeps a read-only fence.
 */
const GEMINI_FETCH_TOOLS = Object.freeze(["web_fetch"]);

/**
 * What a writing worker adds: the same grant as Claude's persisting scope
 * (Write, Edit, Bash). `run_shell_command` is not confined to the project
 * folder, which is also true of Claude's Bash and Pi's bash.
 */
const GEMINI_WRITE_TOOLS = Object.freeze(["write_file", "replace", "run_shell_command"]);

/**
 * The tools a capability record allows on Gemini.
 *
 * Everything else is denied by name-agnostic rules (see geminiPolicyToml), so
 * a tool added in a later Gemini release, an extension's tool, a discovered
 * tool or `save_memory` (which writes to ~/.gemini) is denied without anyone
 * having to list it.
 *
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @returns {string[]}
 */
export function geminiAllowedTools({ writes, network }) {
  return [
    ...GEMINI_READ_TOOLS,
    ...(network ? GEMINI_SEARCH_TOOLS : []),
    ...(network === "fetch" ? GEMINI_FETCH_TOOLS : []),
    ...(writes ? GEMINI_WRITE_TOOLS : []),
  ];
}

/**
 * The policy file a Gemini worker runs under, as TOML.
 *
 * Four rules, highest priority first:
 *
 * 1. Deny every MCP tool (`mcpName = "*"` matches a call from any MCP server).
 *    It comes first so that the allowlist, which names tools without a server,
 *    can never admit an MCP tool, whatever name its server gives it. The
 *    runtime test covers a server exposing its own `read_file`.
 * 2. Deny `invoke_agent`. Rule 4 already denies it, and a headless run does
 *    not offer it; this rule is here because Gemini also matches a subagent
 *    call against the agent's own name, which rule 3 could allow for an agent
 *    named like a read tool.
 * 3. Allow this record's tools.
 * 4. Deny everything else.
 *
 * Gemini resolves a call to the highest-priority matching rule, so rule 4
 * covers every tool the rules above it do not name. A denied tool is also taken out
 * of the tool list the model is given in a headless run.
 *
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @returns {string}
 */
export function geminiPolicyToml(capabilities) {
  const tools = geminiAllowedTools(capabilities).map((tool) => JSON.stringify(tool)).join(", ");
  const denyMessage = JSON.stringify("career-ops does not allow this tool for this worker.");
  return [
    "# Written by career-ops for one Gemini CLI worker run, removed when it exits.",
    "",
    "[[rule]]",
    'toolName = "*"',
    'mcpName = "*"',
    'decision = "deny"',
    "priority = 999",
    `denyMessage = ${denyMessage}`,
    "",
    "[[rule]]",
    'toolName = "invoke_agent"',
    'decision = "deny"',
    "priority = 999",
    `denyMessage = ${denyMessage}`,
    "",
    "[[rule]]",
    `toolName = [${tools}]`,
    'decision = "allow"',
    "priority = 998",
    "",
    "[[rule]]",
    'toolName = "*"',
    'decision = "deny"',
    "priority = 997",
    `denyMessage = ${denyMessage}`,
    "",
  ].join("\n");
}

/**
 * The oldest Gemini CLI the web runs. 0.35.0 added `--admin-policy`, and the
 * policy above was verified against it and against 0.73.0. Gemini 0.34.0 exits
 * on `--admin-policy` as an unknown argument, so it could not run fenced anyway;
 * the version check gives that case a message the user can act on.
 *
 * Exported as DATA, like PI_MIN_VERSION, so the probe checks the version these
 * flags need.
 */
export const GEMINI_MIN_VERSION = "0.35.0";

/**
 * Where Gemini looks for system (admin-tier) policies. When this directory holds
 * any `.toml` file, Gemini ignores `--admin-policy`, so the fence drops to the
 * user tier and the system policies outrank it.
 */
export const GEMINI_SYSTEM_POLICIES_DIRS = Object.freeze({
  darwin: "/Library/Application Support/GeminiCli/policies",
  win32: "C:\\ProgramData\\gemini-cli\\policies",
  default: "/etc/gemini-cli/policies",
});

/**
 * Gemini options that decide permissions, in the kebab-case spelling.
 * assertGeminiArgvUnfenced also catches the camelCase, `--no-` and dotted
 * spellings yargs accepts for each.
 *
 * `--sandbox` is listed because career-ops decides the worker's sandbox
 * (geminiSandboxEnv in gemini-fence.mjs), `--skip-trust` because
 * trusting the folder loads its settings, hooks and MCP servers, and
 * `--extensions` because extensions bring their own MCP servers and hooks.
 */
const GEMINI_PERMISSION_OPTIONS = Object.freeze([
  "yolo",
  "approval-mode",
  "policy",
  "admin-policy",
  "allowed-tools",
  "allowed-mcp-server-names",
  "extensions",
  "sandbox",
  "skip-trust",
]);

/** Short options for the entries above: `-y` (yolo), `-e` (extensions) and `-s` (sandbox). */
const GEMINI_PERMISSION_SHORT = Object.freeze(["y", "e", "s"]);

/**
 * An MCP server name for `--allowed-mcp-server-names`. Gemini starts only the
 * servers that list names, so naming one nobody configures starts none.
 */
export const GEMINI_NO_MCP_SERVER = "career-ops-no-mcp-server";

/**
 * Normalize a long option to the kebab-case name yargs resolves it to:
 * `--approvalMode=yolo`, `--no-sandbox` and `--yolo.x=1` become
 * `approval-mode`, `sandbox` and `yolo`. yargs reads a dotted name as a
 * property of the option before the dot, and still sets that option.
 *
 * @param {string} arg - A token that starts with `--`.
 * @returns {string}
 */
function geminiLongOptionName(arg) {
  const name = arg.slice(2).split("=")[0].split(".")[0].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  return name.startsWith("no-") ? name.slice(3) : name;
}

/**
 * Refuse a Gemini argv whose caller already chose its permissions.
 *
 * Same contract as the Codex and Pi guards: the prompt is the last element and
 * is not scanned. yargs also bundles short booleans, so `-ys` carries `-y`;
 * any single-dash token is refused if it contains a permission letter.
 *
 * @param {string[]} args
 */
function assertGeminiArgvUnfenced(args) {
  const spelled = args.slice(0, -1).find((arg) => {
    if (arg.startsWith("--")) return GEMINI_PERMISSION_OPTIONS.includes(geminiLongOptionName(arg));
    if (arg.startsWith("-") && arg.length > 1) {
      const letters = arg.slice(1).split("=")[0];
      return [...letters].some((letter) => GEMINI_PERMISSION_SHORT.includes(letter));
    }
    return false;
  });
  if (spelled !== undefined) {
    throw new Error(
      `cli-fencing: gemini argv already spells ${JSON.stringify(spelled)}. ` +
        "Permission belongs to the capability record, not the call site — declare it in worker-capabilities.mjs.",
    );
  }
}

/**
 * Run Gemini under the policy file written for this capability record.
 *
 * `policyDir` is the directory gemini-fence.mjs wrote geminiPolicyToml(...)
 * into. It must be given: Gemini skips a `--policy` path that does not exist
 * without an error (verified on 0.73.0), so a guessed path would start an
 * unfenced run that looks fenced. It must not contain a comma either: Gemini
 * splits `--policy` values on commas and skips the pieces, which do not exist.
 *
 * `--approval-mode default` overrides `general.defaultApprovalMode` from
 * settings. The policy outranks every mode's built-in rules either way; the
 * explicit mode keeps the run's other behavior the same for every user.
 *
 * The policy already denies every MCP tool. `--allowed-mcp-server-names` and
 * `--extensions none` also keep configured MCP servers and extensions from
 * starting, which closes what the policy cannot see: an `@` mention of an MCP
 * resource in the prompt is read without a tool call, and extension hooks run
 * outside the policy. Claude workers get the same with `--strict-mcp-config`.
 * Hooks from settings files have no flag; gemini-fence.mjs refuses the run
 * while they are on.
 *
 * The flags go first, as on Pi: `-p` takes the element after it as the prompt.
 *
 * @param {string[]} args
 * @param {import("./worker-capabilities.mjs").Capabilities} _capabilities - Applied through the policy file.
 * @param {{geminiPolicyDir?: string}} [context]
 * @returns {string[]}
 */
function fenceGeminiArgs(args, _capabilities, { geminiPolicyDir } = {}) {
  assertGeminiArgvUnfenced(args);
  if (!geminiPolicyDir) {
    throw new Error(
      "cli-fencing: gemini needs the directory its policy file was written to. " +
        "Spawn it through spawnHeadlessCli, which writes that file before the run.",
    );
  }
  if (geminiPolicyDir.includes(",")) {
    throw new Error(
      `cli-fencing: gemini policy directory ${JSON.stringify(geminiPolicyDir)} contains a comma, ` +
        "which Gemini CLI would split into paths that do not exist and then skip.",
    );
  }
  return [
    "--approval-mode",
    "default",
    "--policy",
    geminiPolicyDir,
    "--admin-policy",
    geminiPolicyDir,
    "--allowed-mcp-server-names",
    GEMINI_NO_MCP_SERVER,
    "--extensions",
    "none",
    ...args,
  ];
}

/**
 * OpenCode (#2507). OpenCode has no flags for permissions. They come from a
 * `permission` block in its JSON config: a map from a permission name (read,
 * edit, bash, webfetch, ...) to "allow", "ask" or "deny", or to a map of
 * patterns. OpenCode merges config from many places (global and project
 * files, `.opencode` folders, the OPENCODE_CONFIG_CONTENT variable, and a
 * few remote and managed sources). It checks each tool call against the
 * rules of the agent that runs, taking the last rule that matches.
 *
 * So the fence is an agent with a random name, defined in
 * OPENCODE_CONFIG_CONTENT and chosen with `--agent`. OpenCode appends an
 * agent's own `permission` block after the global one, so the agent's rules
 * win over anything a user or project file allows. No other file can name
 * an agent it cannot guess. opencode-fence.mjs builds the environment and
 * refuses to start when a source that OpenCode reads after
 * OPENCODE_CONFIG_CONTENT exists, because that source could override the
 * fence.
 *
 * Verified on OpenCode 1.4.0, 1.14.17, 1.16.2, 1.18.35 and 1.19.6 (macOS arm64,
 * 2026-12-18; 1.19.6 was the latest release), with a scripted model server
 * standing in for the provider and a hostile setup: an allow-all `permission`
 * block in global and project config, an allow-all legacy `tools` map, an
 * allow-all override of the `build` agent, OPENCODE_PERMISSION set to allow
 * everything, and an MCP server whose tool writes a file. Under the fence a
 * read-only worker was offered only glob and read. Its calls to write,
 * edit, bash, task, webfetch and the MCP tools all failed, the MCP server was
 * never started, no language server or formatter from config ran, and it could
 * not read `.env`, a file outside the project (by path, `..`, glob or grep), or
 * another session's output in OpenCode's tool-output folder. A writing worker
 * could write and run commands in the project and could not write outside it.
 * Without the fence, a bare `opencode run` wrote through its own tools and the
 * MCP server, and ran the configured language server and formatter. `--auto` is
 * refused in the argv rather than relied on (an explicit deny still won over
 * it). Custom tools ran their code even under `--pure`, and on 1.19.6 so did
 * plugin files, which is why opencode-fence.mjs refuses both.
 * web/tests/lib/opencode-cli-runtime.test.mjs repeats those checks against any
 * opencode binary it finds.
 */

/**
 * The oldest OpenCode the web runs: the oldest release the fence was checked
 * against. 1.4.0 already has per-agent `permission` blocks, OPENCODE_CONFIG_CONTENT,
 * `--pure` and `lsp: false`.
 *
 * Exported as DATA, like GEMINI_MIN_VERSION, so the probe checks it.
 */
export const OPENCODE_MIN_VERSION = "1.4.0";

/**
 * The first OpenCode version the web refuses. OpenCode changes how it loads
 * config often, and a new major release has not been checked. Moving this
 * cap needs another run of the runtime tests.
 */
export const OPENCODE_UNVERIFIED_VERSION = "2.0.0";

/**
 * The fence agent's name. Random per run (opencode-fence.mjs), so no config
 * file can define an agent with the same name and add rules after the
 * fence's. Pinned to this shape so fenceOpencodeArgs never passes a name that
 * a config file could have guessed.
 */
export const OPENCODE_AGENT_NAME = /^career-ops-[0-9a-f]{16}$/;

/**
 * The fence agent's permission rules for one capability record.
 *
 * `"*": "deny"` comes first. OpenCode takes the last matching rule, so every
 * permission the later keys do not allow stays denied. That includes tools
 * from later releases, plugins and MCP servers, `task` (subagents), `skill`,
 * `todowrite`, `lsp` and `question`. A tool denied by a `*` rule is also left
 * out of the tools the model is given.
 *
 * - `read` allows everything except `.env` files, which OpenCode itself only
 *   asks about by default. MCP resources are read under the `read` permission
 *   with the pattern `mcp:<server>:<uri>`, so `mcp:*` is denied as well.
 * - `glob` lists the project. `grep` stays denied: OpenCode's grep runs
 *   ripgrep with `--hidden` and checks only the `grep` permission, against
 *   the search pattern, never `read`'s file rules, so it would return lines
 *   from `.env`. A worker that needs a search reads the files.
 * - `websearch` and `webfetch` follow the record's `network` value, as on Gemini.
 * - A writing worker gets `edit` (which covers write, edit and apply_patch) and
 *   `bash`, the same grant as Claude's Write, Edit and Bash. OpenCode's bash is
 *   not sandboxed, just as Claude's and Gemini's shells are not.
 * - `external_directory` is denied, so file tools stay inside the project:
 *   the folder OpenCode is started in and, when that folder is inside a git
 *   repository, that repository. OpenCode compares paths as text, so a
 *   symlink inside the project that points outside it is followed.
 * - OpenCode then allows every agent its truncated-tool-output folder
 *   (`<data>/tool-output/*`, shared by every session on the machine) unless
 *   the agent denies that exact glob. `toolOutputGlob` names it, so the deny
 *   holds there too; without it a worker could read another session's output.
 *
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @param {{toolOutputGlob?: string}} [options]
 * @returns {Record<string, string | Record<string, string>>}
 */
export function opencodeAgentPermission({ writes, network }, { toolOutputGlob } = {}) {
  return {
    "*": "deny",
    read: { "*": "allow", "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow", "mcp:*": "deny" },
    glob: "allow",
    ...(network ? { websearch: "allow" } : {}),
    ...(network === "fetch" ? { webfetch: "allow" } : {}),
    ...(writes ? { edit: "allow", bash: "allow" } : {}),
    external_directory: toolOutputGlob ? { "*": "deny", [toolOutputGlob]: "deny" } : "deny",
  };
}

/**
 * The OPENCODE_CONFIG_CONTENT for one worker run.
 *
 * Besides the agent, it turns off what runs outside the permission rules:
 *
 * - Every MCP server configured in a file OpenCode reads, by name. OpenCode
 *   starts a configured server (a local command) when it starts, before any
 *   tool call. The rules deny the server's tools, but the process would
 *   still run.
 * - `lsp` and `formatter`. OpenCode starts language servers when the model
 *   reads a file and runs formatters after an edit. Both are commands from
 *   config.
 * - `share`. OpenCode 1.4.0 uploads a session to opencode.ai when `share` is
 *   "auto". Later releases dropped sharing and still accept "disabled".
 *
 * `default_agent` names the fence agent too. When `--agent` names an agent
 * OpenCode did not load, `opencode run` falls back to the default agent; with
 * `default_agent` set to an agent that is missing, OpenCode refuses the prompt
 * before any model request instead of running as `build`.
 *
 * The values here override the same keys in user and project files because
 * OpenCode merges OPENCODE_CONFIG_CONTENT after them.
 *
 * @param {import("./worker-capabilities.mjs").Capabilities} capabilities
 * @param {{agentName: string, toolOutputGlob: string, mcpServerNames?: string[]}} options
 * @returns {Record<string, unknown>}
 */
export function opencodeFenceConfig(capabilities, { agentName, toolOutputGlob, mcpServerNames = [] }) {
  if (!OPENCODE_AGENT_NAME.test(agentName)) {
    throw new Error(`cli-fencing: ${JSON.stringify(agentName)} is not a career-ops OpenCode agent name.`);
  }
  if (typeof toolOutputGlob !== "string" || !/[\\/]tool-output[\\/]\*$/.test(toolOutputGlob)) {
    throw new Error("cli-fencing: the OpenCode fence needs the glob of OpenCode's tool-output folder to deny it.");
  }
  return {
    agent: {
      [agentName]: {
        mode: "primary",
        description: "career-ops worker",
        permission: opencodeAgentPermission(capabilities, { toolOutputGlob }),
      },
    },
    default_agent: agentName,
    mcp: Object.fromEntries(mcpServerNames.map((name) => [name, { enabled: false }])),
    lsp: false,
    formatter: false,
    share: "disabled",
  };
}

/**
 * `opencode run` options that decide permissions or what the run can reach,
 * in kebab-case. assertOpencodeArgvUnfenced also catches the camelCase,
 * `--no-` and dotted spellings yargs accepts.
 *
 * - `auto` (and its aliases `yolo` and `dangerously-skip-permissions`)
 *   approves what the rules would otherwise ask about.
 * - `agent` and `pure` are the fence's own options.
 * - `attach`, `port`, `password` and `username` run the prompt on another
 *   OpenCode server, under that server's config.
 * - `continue`, `session`, `fork`, `replay` and `replay-limit` reuse an
 *   earlier session, with that session's history.
 * - `command` runs a command template, which can include files and shell
 *   output. `file` attaches files outside the permission check, and `dir`
 *   moves the run to another folder.
 * - `share` uploads the session on 1.4.0. `interactive` and `mini` start an
 *   interactive mode.
 */
const OPENCODE_PERMISSION_OPTIONS = Object.freeze([
  "auto",
  "yolo",
  "dangerously-skip-permissions",
  "agent",
  "pure",
  "attach",
  "port",
  "password",
  "username",
  "continue",
  "session",
  "fork",
  "replay",
  "replay-limit",
  "command",
  "file",
  "dir",
  "share",
  "interactive",
  "mini",
]);

/** Short options for the entries above: `-c`, `-s`, `-f`, `-i`, `-p` and `-u`. */
const OPENCODE_PERMISSION_SHORT = Object.freeze(["c", "s", "f", "i", "p", "u"]);

/**
 * Refuse an OpenCode argv whose caller already chose its permissions.
 *
 * Same contract as the other guards: the prompt is the last element and is
 * not scanned. `run` is the first element, so it is skipped too. A `--`
 * before the prompt is refused as well: the fence adds its own, and
 * anything after an earlier one would become part of the message.
 *
 * @param {string[]} args
 */
function assertOpencodeArgvUnfenced(args) {
  const spelled = args.slice(1, -1).find((arg) => {
    if (arg === "--") return true;
    if (arg.startsWith("--")) return OPENCODE_PERMISSION_OPTIONS.includes(geminiLongOptionName(arg));
    if (arg.startsWith("-") && arg.length > 1) {
      const letters = arg.slice(1).split("=")[0];
      return [...letters].some((letter) => OPENCODE_PERMISSION_SHORT.includes(letter));
    }
    return false;
  });
  if (spelled !== undefined) {
    throw new Error(
      `cli-fencing: opencode argv already spells ${JSON.stringify(spelled)}. ` +
        "Permission belongs to the capability record, not the call site — declare it in worker-capabilities.mjs.",
    );
  }
}

/**
 * Run `opencode run` as the fence agent.
 *
 * `opencodeAgent` is the agent name opencode-fence.mjs defined in the
 * worker's OPENCODE_CONFIG_CONTENT. It must be given. When OpenCode does not
 * find the agent named by `--agent`, it prints a warning and runs as its
 * `build` agent, which may do everything. opencode-fence.mjs watches for
 * that warning too (watchOpencodeAgent).
 *
 * `--pure` asks OpenCode not to load plugins, which run code in its own
 * process outside the permission rules. It is passed as a second layer only:
 * OpenCode 1.19.6 still loads plugin files with it, so opencode-fence.mjs
 * refuses to start while any plugin or custom tool is configured. `--` ends
 * the options, so a prompt that starts with a dash stays a prompt.
 *
 * @param {string[]} args - `["run", ..., prompt]`, as clis.ts spells it.
 * @param {import("./worker-capabilities.mjs").Capabilities} _capabilities - Applied through the agent's config.
 * @param {{opencodeAgent?: string}} [context]
 * @returns {string[]}
 */
function fenceOpencodeArgs(args, _capabilities, { opencodeAgent } = {}) {
  if (args.length < 2 || args[0] !== "run") {
    throw new Error('cli-fencing: opencode is fenced only as `opencode run <prompt>`, and this argv does not start with "run".');
  }
  assertOpencodeArgvUnfenced(args);
  if (!opencodeAgent || !OPENCODE_AGENT_NAME.test(opencodeAgent)) {
    throw new Error(
      "cli-fencing: opencode needs the name of the agent its fence was defined under. " +
        "Spawn it through spawnHeadlessCli, which defines that agent before the run.",
    );
  }
  return ["run", "--pure", "--agent", opencodeAgent, ...args.slice(1, -1), "--", args[args.length - 1]];
}

/**
 * Per-CLI fencing. The single table: a CLI is fenceable iff it appears here.
 *
 * The runtimes absent from this table are absent because nobody has verified a
 * mechanism on a machine that has them, not because none exists. Grok postdates
 * #2507 and has not been looked at at all — which is why no count is written here,
 * the previous version of this comment having said "five" while six runtimes were
 * unfenced. #2507 records the leads for whoever picks this up: qwen appears to
 * expose `--approval-mode` plus a container `--sandbox` (needs Docker/Podman),
 * copilot `--allow-tool`/`--deny-tool`, and antigravity has no public
 * documentation found. Each needs probing on a box
 * that has it — the issue is explicit that an unverifiable claim must warn rather
 * than assert enforcement.
 *
 * @type {Record<string, (args: string[], capabilities: import("./worker-capabilities.mjs").Capabilities, context?: {geminiPolicyDir?: string, opencodeAgent?: string}) => string[]>}
 */
const FENCERS = Object.freeze({
  claude: verifyClaudeArgs,
  codex: fenceCodexArgs,
  pi: fencePiArgs,
  gemini: fenceGeminiArgs,
  opencode: fenceOpencodeArgs,
});

/**
 * @typedef {Object} FencingReport
 * @property {"full"|"partial"|"none"} level - How much of the declared record actually applies.
 * @property {string|null} notice - User-facing sentence, or null when there is nothing to say.
 */

/**
 * Grade what fencing actually achieves for this worker on this runtime.
 *
 * Three levels, because a boolean could not tell the truth about the middle one.
 * Codex has no read-only-plus-network policy, so a worker that must fetch but is
 * not asked to write still receives a writable workspace — the run is fenced on
 * one axis and not the other. Reporting that as simply "enforced" is exactly what
 * #2507 asks us not to do: *"rather than letting a run look fenced when it isn't."*
 *
 * This is also the ONE source of the notice text. It used to be a separate builder
 * that two routes then spelled into byte-identical hunks; now a route emits
 * `report.notice` and there is nothing to keep in step.
 *
 * @param {{cliId: string, cliName: string, capabilities: import("./worker-capabilities.mjs").Capabilities}} run
 * @returns {FencingReport}
 */
export function fencingReport({ cliId, cliName, capabilities }) {
  if (!Object.hasOwn(FENCERS, cliId)) {
    return {
      level: "none",
      notice: `${cliName} ${UNFENCED_MARKER} — this agent runs with its default access`,
    };
  }
  // Codex and Pi only. Claude expresses both axes as tool flags, so it is never
  // partial: verifyClaudeArgs refuses any argv that does not deny what the record
  // forbids.
  //
  // "fetch", not any web access: a search-only worker reaches the web through the
  // model's own tool and keeps a genuine read-only sandbox, so grading it partial
  // would be the same dishonesty in the opposite direction.
  if (cliId === "codex" && !capabilities.writes && capabilities.network === "fetch") {
    return {
      level: "partial",
      notice: `${cliName} ${PARTIAL_MARKER}: this worker has to open urls it is handed, which its sandbox ` +
        "only allows alongside write access — its writes are confined to the project folder, not blocked",
    };
  }
  // Pi has no web tool, so any web access, "search" included, comes through
  // bash (fencePiArgs). Its shell is not sandboxed, so unlike Codex's writes they
  // are not confined to the project folder.
  if (cliId === "pi" && !capabilities.writes && capabilities.network) {
    return {
      level: "partial",
      notice: `${cliName} ${PARTIAL_MARKER}: it has no web tool of its own, so this worker reaches the web ` +
        "through its shell, which can also change files",
    };
  }
  return { level: "full", notice: null };
}

/** Stable fragments of the two notices, so the UI can spot either without re-deriving a sentence. */
const UNFENCED_MARKER = "cannot be permission-restricted";
const PARTIAL_MARKER = "is only partly restricted";

/**
 * Does this run-step label carry a fencing notice?
 *
 * Exported for the worker card, which renders a sticky warning rather than letting
 * the notice scroll out of its single latest-step slot. A predicate rather than a
 * marker constant because there are now two notice shapes, and a detector that
 * knows only one goes quietly stale the day the second is added.
 *
 * @param {string|undefined} label
 * @returns {boolean}
 */
export function isFencingNotice(label) {
  return typeof label === "string" && (label.includes(UNFENCED_MARKER) || label.includes(PARTIAL_MARKER));
}

/**
 * Apply this CLI's permission mechanism to an argv.
 *
 * A fenceable CLI's entry either rewrites the argv (codex: sandbox flags; pi: a tool allowlist) or
 * verifies it (claude: its restriction is already in the flags the caller
 * spelled). Anything absent from FENCERS is passed through untouched — we have no
 * verified mechanism for those runtimes, and inventing one would be worse than
 * reporting the gap, which fencingReport does.
 *
 * `geminiPolicyDir` is read by the Gemini entry only: see fenceGeminiArgs.
 * `opencodeAgent` is read by the OpenCode entry only: see fenceOpencodeArgs.
 *
 * @param {{cliId: string, args: string[], capabilities: import("./worker-capabilities.mjs").Capabilities, geminiPolicyDir?: string, opencodeAgent?: string}} invocation
 * @returns {{args: string[]}}
 */
export function fenceArgs({ cliId, args, capabilities, geminiPolicyDir, opencodeAgent }) {
  // Object.hasOwn, exactly as fencingReport does. A bare `FENCERS[cliId]` also
  // resolves inherited Object.prototype members, so a cliId of "toString" or
  // "constructor" yields a truthy function that would then be CALLED as a fencer
  // — returning a string or the argv untouched, either way silently unfenced.
  // Not reachable while routes resolve through resolveCli, but this module's
  // claim is that membership in FENCERS is the whole answer, so both entry
  // points have to agree on what membership means.
  if (!Object.hasOwn(FENCERS, cliId)) return { args };
  return { args: FENCERS[cliId](args, capabilities, { geminiPolicyDir, opencodeAgent }) };
}
