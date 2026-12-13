/**
 * gemini-fence.mjs — the file-system half of fencing a Gemini CLI worker (#2507).
 *
 * cli-fencing.mjs decides what a Gemini worker may do (geminiPolicyToml) and
 * how the argv says so (fenceGeminiArgs). That module is imported by a client
 * component, so it cannot write files or read the environment. This one does:
 * it writes the policy file the argv points at, checks the conditions under
 * which Gemini would not apply it, and removes the file when the run ends.
 *
 * Gemini skips a `--policy` path that does not exist, and does not report it,
 * so a run whose policy file is missing or outranked would look fenced and not
 * be. Every condition this module can see before the run that would cause that
 * refuses to start the worker, as does configuration that runs commands
 * outside the policy (hooks) or puts the worker where it cannot be stopped (a
 * container sandbox). A policy file Gemini finds but rejects is reported only
 * once Gemini is running; watchGeminiPolicyLoad stops the worker then.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GEMINI_NO_MCP_SERVER, GEMINI_SYSTEM_POLICIES_DIRS, geminiPolicyToml } from "./cli-fencing.mjs";
import { assertGeminiVersionSupported } from "./cli-fencing-probe.mjs";

const POLICY_FILE_NAME = "career-ops-fence.toml";
const POLICY_DIR_PREFIX = "career-ops-gemini-policy-";
const GEMINI_POLICY_LOAD_ERROR = /Policy file error in career-ops-(?:fence\.toml|gemini-policy-)/;

/**
 * Where Gemini reads system policies on this platform.
 *
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function geminiSystemPoliciesDir(platform = process.platform) {
  return platform === "darwin" || platform === "win32"
    ? GEMINI_SYSTEM_POLICIES_DIRS[platform]
    : GEMINI_SYSTEM_POLICIES_DIRS.default;
}

/**
 * Refuse when the machine has system (admin-tier) Gemini policies.
 *
 * With any `.toml` there, Gemini ignores `--admin-policy` and ranks those
 * policies above the fence, so they can allow what the fence denies. They are
 * set by whoever administers the machine; career-ops leaves them alone and
 * does not start a worker it cannot vouch for. A directory that does not exist,
 * or holds no policy file, is the normal case.
 *
 * Any other read failure refuses too: if the directory cannot be listed,
 * career-ops cannot know whether Gemini will find policies in it.
 *
 * @param {string} dir
 */
export function assertNoGeminiSystemPolicies(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return;
    throw new Error(
      `career-ops could not check Gemini CLI's system policy folder (${dir}): ${/** @type {Error} */ (error).message}. ` +
        "It will not start a Gemini worker without knowing whether those policies override its restrictions.",
    );
  }
  if (entries.some((name) => name.endsWith(".toml"))) {
    throw new Error(
      `Gemini CLI has system policies in ${dir}. Gemini ranks them above the restrictions career-ops sets for ` +
        "each worker, so career-ops will not start a Gemini worker on this machine. Choose another CLI in Config.",
    );
  }
}

/**
 * Where Gemini reads system settings and system defaults, honoring the same
 * environment overrides Gemini does. A relative override is resolved against
 * the folder Gemini runs in, as Gemini resolves it.
 *
 * The built-in locations belong to `platform` and are joined with that
 * platform's path rules, so the answer for "linux" is the same on any
 * machine. An override is a path on this machine and keeps its rules.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} [platform]
 * @param {string} [cwd] - The folder the worker runs in.
 * @returns {{settings: string, defaults: string}}
 */
export function geminiSystemSettingsPaths(env, platform = process.platform, cwd = process.cwd()) {
  const settingsPath = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ? path : platform === "win32" ? path.win32 : path.posix;
  const settings = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH
    ? path.resolve(cwd, env.GEMINI_CLI_SYSTEM_SETTINGS_PATH)
    : platform === "darwin"
      ? "/Library/Application Support/GeminiCli/settings.json"
      : platform === "win32"
        ? "C:\\ProgramData\\gemini-cli\\settings.json"
        : "/etc/gemini-cli/settings.json";
  const defaults = env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH
    ? path.resolve(cwd, env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH)
    : settingsPath.join(settingsPath.dirname(settings), "system-defaults.json");
  return { settings, defaults };
}

/**
 * The home folder Gemini will use for the worker: GEMINI_CLI_HOME, else the
 * account's home, as an absolute path. prepareGeminiFence pins it in the
 * worker's environment, so Gemini, and a sandboxed Gemini it starts, read
 * the user settings checked here and not ones a .env file points at.
 *
 * An empty home refuses: Gemini would fall back to a folder under the temp
 * directory, which other local accounts may be able to create.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} cwd
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function geminiHome(env, cwd, platform = process.platform) {
  // Node's os.homedir() in Gemini reads HOME (USERPROFILE on Windows) when it
  // is set, even to "", and the account database only when it is not.
  const key = platform === "win32" ? "USERPROFILE" : "HOME";
  const home = env.GEMINI_CLI_HOME || (Object.hasOwn(env, key) ? env[key] : os.userInfo().homedir);
  if (!home) {
    throw new Error("career-ops could not tell which home folder Gemini CLI would use (HOME is empty). Set HOME or GEMINI_CLI_HOME for career-ops.");
  }
  return path.resolve(cwd, home);
}

/**
 * Remove // and /* *\/ comments outside strings, as Gemini does before it
 * parses a settings file.
 *
 * @param {string} text
 * @returns {string}
 */
function stripJsonComments(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else {
      out += c;
    }
  }
  return out;
}

/**
 * @typedef {Object} GeminiSettingsLayer
 * @property {string} file
 * @property {"system"|"workspace"|"user"|"defaults"} scope
 * @property {Record<string, any>} settings
 */

/**
 * The settings files Gemini merges, highest precedence first, as parsed
 * objects. A missing file is left out. One that exists but cannot be read
 * or parsed refuses the run: career-ops cannot tell what it configures.
 *
 * @param {{env: NodeJS.ProcessEnv, cwd: string, platform?: NodeJS.Platform}} options
 * @returns {GeminiSettingsLayer[]}
 */
export function readGeminiSettings({ env, cwd, platform = process.platform }) {
  const system = geminiSystemSettingsPaths(env, platform, cwd);
  const home = geminiHome(env, cwd, platform);
  /** @type {[GeminiSettingsLayer["scope"], string][]} */
  const files = [
    ["system", system.settings],
    ["workspace", path.join(cwd, ".gemini", "settings.json")],
    ["user", path.join(home, ".gemini", "settings.json")],
    ["defaults", system.defaults],
  ];
  /** @type {GeminiSettingsLayer[]} */
  const layers = [];
  for (const [scope, file] of files) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") continue;
      throw new Error(`career-ops could not read the Gemini CLI settings file ${file}: ${/** @type {Error} */ (error).message}.`);
    }
    let settings;
    try {
      settings = JSON.parse(stripJsonComments(text));
    } catch (error) {
      throw new Error(`career-ops could not parse the Gemini CLI settings file ${file}: ${/** @type {Error} */ (error).message}.`);
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      throw new Error(`The Gemini CLI settings file ${file} does not hold a JSON object, which is what Gemini expects; career-ops cannot tell what it configures.`);
    }
    layers.push({ file, scope, settings });
  }
  return layers;
}

/**
 * Refuse while Gemini would run hooks.
 *
 * A hook is a command from settings that Gemini runs on events such as
 * SessionStart or BeforeTool, with the tool call as its input. It runs outside
 * the policy, whatever the worker may do, and Gemini has no flag to turn hooks
 * off. Extension hooks are already off (`--extensions none`).
 *
 * Hooks count as enabled unless a user or workspace file sets
 * `hooksConfig.enabled` to false (the workspace wins over the user) and
 * system settings do not set it to anything truthy: Gemini keeps a value of
 * the wrong type as written and enables hooks on any truthy one. A `false`
 * in system settings or system defaults is not trusted to disable them:
 * Gemini 0.73 skips a system file it does not consider secure.
 *
 * @param {GeminiSettingsLayer[]} layers
 * @param {string} cwd
 */
export function assertGeminiHooksOff(layers, cwd) {
  const configured = layers.filter(({ settings }) => {
    const hooks = settings.hooks;
    return hooks && typeof hooks === "object" && Object.values(hooks).some((entries) => Array.isArray(entries) && entries.length > 0);
  });
  if (configured.length === 0) return;
  const enabled = (scope) => layers.find((layer) => layer.scope === scope)?.settings.hooksConfig?.enabled;
  const local = enabled("workspace") ?? enabled("user");
  const off = local === false && !enabled("system");
  if (off) return;
  throw new Error(
    `Gemini CLI hooks are configured in ${configured.map(({ file }) => file).join(", ")}. Hooks run their own ` +
      "commands outside the restrictions career-ops sets for each worker, so career-ops will not start a Gemini worker " +
      `while they are on. Turn them off for this folder with "hooksConfig": { "enabled": false } in ` +
      `${path.join(cwd, ".gemini", "settings.json")}, or choose another CLI in Config.`,
  );
}

/**
 * Refuse while settings name a tool discovery command.
 *
 * Gemini runs `tools.discoveryCommand` at every start to list extra tools.
 * Those tools are denied by the policy, but the command itself runs outside
 * it, like a hook.
 *
 * @param {GeminiSettingsLayer[]} layers
 */
export function assertNoGeminiToolDiscovery(layers) {
  const layer = layers.find(({ settings }) => {
    const command = settings.tools?.discoveryCommand;
    return command !== undefined && command !== null && command !== "";
  });
  if (!layer) return;
  throw new Error(
    `Gemini CLI settings in ${layer.file} set tools.discoveryCommand. Gemini runs that command at every start, outside ` +
      "the restrictions career-ops sets for each worker, so career-ops will not start a Gemini worker while it is set.",
  );
}

/**
 * Refuse while settings define an MCP server with the name the fence allows.
 *
 * The fence passes `--allowed-mcp-server-names` with a name no real server
 * should have, so that no configured server starts. A server configured under
 * that very name would start.
 *
 * @param {GeminiSettingsLayer[]} layers
 */
export function assertNoGeminiFenceMcpServer(layers) {
  const layer = layers.find(({ settings }) => {
    const servers = settings.mcpServers;
    return servers && typeof servers === "object" && Object.hasOwn(servers, GEMINI_NO_MCP_SERVER);
  });
  if (!layer) return;
  throw new Error(
    `Gemini CLI settings in ${layer.file} define an MCP server named "${GEMINI_NO_MCP_SERVER}". career-ops uses that name ` +
      "to keep every MCP server from starting for its workers, so it will not start a Gemini worker while one has it.",
  );
}

/** Gemini's built-in macOS Seatbelt profiles. Each can read the policy folder (see geminiPolicyParentDir). */
export const GEMINI_SEATBELT_PROFILES = Object.freeze([
  "permissive-open",
  "permissive-proxied",
  "restrictive-open",
  "restrictive-proxied",
  "strict-open",
  "strict-proxied",
]);

/**
 * Parse a .env file the way Gemini does (dotenv 17's `parse`): quoted values
 * keep a `#`, an unquoted value ends at one, the last assignment of a key
 * wins, and a double-quoted value expands \n and \r.
 *
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseDotenv(text) {
  const line = /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;
  const source = text.replace(/\r\n?/gm, "\n");
  /** @type {Record<string, string>} */
  const values = {};
  for (let match = line.exec(source); match !== null; match = line.exec(source)) {
    let value = (match[2] || "").trim();
    const quote = value[0];
    value = value.replace(/^(['"`])([\s\S]*)\1$/gm, "$2");
    if (quote === '"') value = value.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
    values[match[1]] = value;
  }
  return values;
}

/**
 * The two variables Gemini reads from the first .env file it finds that
 * matter here, if that file sets them.
 *
 * Gemini looks in `.gemini/.env`, then `.env`, in the working folder and
 * each parent, then the same two in the home folder, and loads only the
 * first file it finds. It never overrides a variable already in its
 * environment.
 *
 * @param {string} cwd
 * @param {string} home
 * @returns {{GEMINI_SANDBOX?: string, SEATBELT_PROFILE?: string}}
 */
function geminiDotenv(cwd, home) {
  const candidates = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    candidates.push(path.join(dir, ".gemini", ".env"), path.join(dir, ".env"));
    if (path.dirname(dir) === dir) break;
  }
  candidates.push(path.join(home, ".gemini", ".env"), path.join(home, ".env"));
  for (const file of candidates) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const values = parseDotenv(text);
    return { GEMINI_SANDBOX: values.GEMINI_SANDBOX, SEATBELT_PROFILE: values.SEATBELT_PROFILE };
  }
  return {};
}

/**
 * Decide the sandbox the worker runs in, and pin it in its environment.
 *
 * Gemini takes the sandbox from GEMINI_SANDBOX (set in the environment or by
 * a .env file) before `tools.sandbox` in settings. career-ops resolves it the
 * same way and passes the result as GEMINI_SANDBOX, so nothing Gemini reads
 * later can choose another.
 *
 * Only two are supported: no sandbox, and macOS Seatbelt (`sandbox-exec`)
 * with a built-in profile. A container sandbox (docker, podman, runsc, lxc)
 * runs the worker where career-ops cannot stop it if the policy fails to
 * load, and lxc cannot see the policy file at all; Windows' native sandbox
 * and custom Seatbelt profiles have not been checked. Those refuse.
 *
 * @param {{env: NodeJS.ProcessEnv, layers: GeminiSettingsLayer[], cwd: string, platform?: NodeJS.Platform}} options
 * @returns {{GEMINI_SANDBOX: string, SEATBELT_PROFILE?: string, SANDBOX?: string}}
 */
export function geminiSandboxEnv({ env, layers, cwd, platform = process.platform }) {
  const dotenv = geminiDotenv(cwd, geminiHome(env, cwd, platform));
  const fromEnv = (env.GEMINI_SANDBOX ?? "").trim() || (dotenv.GEMINI_SANDBOX ?? "").trim();
  /** @type {unknown} */
  let chosen = fromEnv || undefined;
  let source = env.GEMINI_SANDBOX?.trim() ? "GEMINI_SANDBOX" : "GEMINI_SANDBOX in a .env file";
  if (chosen === undefined) {
    const layer = layers.find(({ settings }) => settings.tools?.sandbox !== undefined);
    const option = layer?.settings.tools.sandbox;
    chosen = option && typeof option === "object" ? (option.enabled ? (option.command ?? true) : false) : option;
    if (typeof chosen === "string") chosen = chosen.replace(/^\$\{?(\w+)\}?$/, (_, name) => env[name] ?? "");
    source = layer ? `tools.sandbox in ${layer.file}` : "";
  }
  const value = String(chosen ?? "").trim().toLowerCase();
  if (value === "" || value === "false" || value === "0") return { GEMINI_SANDBOX: "false" };
  if (value === "sandbox-exec" && platform === "darwin") {
    const profile = (env.SEATBELT_PROFILE ?? "").trim() || (dotenv.SEATBELT_PROFILE ?? "").trim() || "permissive-open";
    if (!GEMINI_SEATBELT_PROFILES.includes(profile)) {
      throw new Error(
        `SEATBELT_PROFILE=${profile} is not one of Gemini CLI's built-in Seatbelt profiles. career-ops has not checked ` +
          `that it lets Gemini read the worker's policy, so it will not start a Gemini worker. Use one of: ${GEMINI_SEATBELT_PROFILES.join(", ")}.`,
      );
    }
    if (env.GEMINI_SANDBOX_PROXY_COMMAND?.trim()) {
      throw new Error(
        "GEMINI_SANDBOX_PROXY_COMMAND is set. Gemini CLI runs that command alongside a sandboxed worker, outside the " +
          "restrictions career-ops sets and out of reach of its stop, so career-ops will not start a Gemini worker with it.",
      );
    }
    // SANDBOX tells Gemini it is already inside a sandbox, and it would skip Seatbelt.
    return { GEMINI_SANDBOX: "sandbox-exec", SEATBELT_PROFILE: profile, SANDBOX: "" };
  }
  throw new Error(
    `Gemini CLI is set to run in the "${value}" sandbox (${source}). career-ops runs Gemini workers only without a ` +
      "sandbox or in macOS Seatbelt (sandbox-exec): inside a container it cannot stop a worker whose policy failed to " +
      "load. Set GEMINI_SANDBOX to false, or to sandbox-exec on macOS, for career-ops.",
  );
}

/**
 * The folder to create the per-run policy folder in.
 *
 * The realpath, because on macOS os.tmpdir() is a symlink into /private.
 * The strict Seatbelt profiles let Gemini read under /private but not under
 * an arbitrary TMPDIR, so a temp folder elsewhere is swapped for /private/tmp;
 * the other built-in profiles allow every read. Gemini reports a policy it
 * cannot read and keeps running, which is why this does not wait for that.
 *
 * @param {string} tmpDir
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function geminiPolicyParentDir(tmpDir, platform = process.platform) {
  const real = fs.realpathSync(tmpDir);
  if (platform === "darwin" && !real.startsWith("/private/")) return "/private/tmp";
  return real;
}

/**
 * Stop a Gemini worker that reports it could not use the career-ops policy.
 *
 * Gemini treats an unreadable policy file, a TOML error and a schema error
 * alike: it prints "[TIER] Policy file error in <name>" to stderr and runs
 * without that file. The name is the policy file, or the policy folder when
 * the folder itself could not be read. Gemini prints it before its first
 * model request, and the worker is killed as soon as it arrives. That is a
 * race with the model's first reply rather than a guarantee, but the kill has
 * a whole model round trip to win.
 *
 * Gemini runs the worker in a child of the process career-ops started (it
 * re-launches itself, and a sandbox adds another level), so `child` must be
 * one whose kill() signals its process group, as spawnHeadlessCli arranges
 * on POSIX. On Windows prepareGeminiFence turns the re-launch off instead,
 * and allows no sandbox there.
 *
 * @param {import("node:child_process").ChildProcess} child
 */
export function watchGeminiPolicyLoad(child) {
  if (!child.stderr) return;
  // Only the end of earlier output is kept, enough to catch the message split
  // across two chunks; each new chunk is scanned whole, however long.
  let tail = "";
  const onData = (/** @type {Buffer|string} */ chunk) => {
    const text = tail + String(chunk);
    if (!GEMINI_POLICY_LOAD_ERROR.test(text)) {
      tail = text.slice(-512);
      return;
    }
    child.stderr?.off("data", onData);
    child.kill("SIGKILL");
  };
  child.stderr.on("data", onData);
}

/**
 * @typedef {Object} GeminiFence
 * @property {string} policyDir - The folder to pass to fenceArgs as geminiPolicyDir.
 * @property {NodeJS.ProcessEnv} env - The environment to spawn Gemini with.
 * @property {() => void} cleanup - Removes the policy folder. Call once the child has exited.
 */

/**
 * Check that Gemini will apply a fence, then write it.
 *
 * The policy goes in a fresh folder from mkdtemp, which only the current user
 * can enter (mode 0700 on POSIX), so another local account cannot swap the file
 * between this write and Gemini's read. The folder name is random per run, so
 * two concurrent workers never share or delete each other's policy.
 *
 * The folder path must not contain a comma. Gemini splits `--policy` on
 * commas and skips the pieces (a Windows profile folder such as
 * "Smith, John" puts one in the temp path).
 *
 * The environment pins the sandbox (geminiSandboxEnv), the home folder and
 * the system settings paths to the ones checked here, so a .env file cannot
 * change them: Gemini never loads a .env value for a variable that is already
 * set, even to an empty string. The same keeps a .env file from setting
 * GEMINI_SANDBOX_PROXY_COMMAND (a command Gemini starts beside a sandboxed
 * worker) or DEBUG (which opens a Node inspector port in the Seatbelt child);
 * both are pinned empty.
 *
 * On Windows, GEMINI_CLI_NO_RELAUNCH keeps Gemini from re-running itself in a
 * child process. spawnHeadlessCli has no process-group kill there, so without
 * it watchGeminiPolicyLoad would stop the parent and leave that child running.
 *
 * @param {{binPath: string, capabilities: import("./worker-capabilities.mjs").Capabilities, env?: NodeJS.ProcessEnv, cwd?: string, systemPoliciesDir?: string, tmpDir?: string, platform?: NodeJS.Platform}} options
 * @returns {GeminiFence}
 */
export function prepareGeminiFence({
  binPath,
  capabilities,
  env = process.env,
  cwd = process.cwd(),
  systemPoliciesDir = geminiSystemPoliciesDir(),
  tmpDir = os.tmpdir(),
  platform = process.platform,
}) {
  assertGeminiVersionSupported(binPath, env);
  assertNoGeminiSystemPolicies(systemPoliciesDir);
  const layers = readGeminiSettings({ env, cwd, platform });
  assertGeminiHooksOff(layers, cwd);
  assertNoGeminiToolDiscovery(layers);
  assertNoGeminiFenceMcpServer(layers);
  const sandbox = geminiSandboxEnv({ env, layers, cwd, platform });
  const home = geminiHome(env, cwd, platform);
  const systemSettings = geminiSystemSettingsPaths(env, platform, cwd);

  const parent = geminiPolicyParentDir(tmpDir, platform);
  if (parent.includes(",")) throw commaInPathError(parent);
  const policyDir = fs.realpathSync(fs.mkdtempSync(path.join(parent, POLICY_DIR_PREFIX)));
  try {
    if (policyDir.includes(",")) throw commaInPathError(policyDir);
    fs.writeFileSync(path.join(policyDir, POLICY_FILE_NAME), geminiPolicyToml(capabilities), { mode: 0o600, flag: "wx" });
  } catch (error) {
    fs.rmSync(policyDir, { recursive: true, force: true });
    throw error;
  }

  let cleaned = false;
  return {
    policyDir,
    env: {
      ...env,
      ...sandbox,
      GEMINI_SANDBOX_PROXY_COMMAND: "",
      DEBUG: "",
      GEMINI_CLI_HOME: home,
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: systemSettings.settings,
      GEMINI_CLI_SYSTEM_DEFAULTS_PATH: systemSettings.defaults,
      ...(platform === "win32" ? { GEMINI_CLI_NO_RELAUNCH: "true" } : {}),
    },
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      try {
        fs.rmSync(policyDir, { recursive: true, force: true });
      } catch {
        /* best-effort: a leftover policy file restricts nothing it should not */
      }
    },
  };
}

/** @param {string} dir */
function commaInPathError(dir) {
  return new Error(
    `The temp folder career-ops writes Gemini CLI's policy to (${dir}) contains a comma. Gemini splits policy paths on ` +
      "commas, so it would not find the policy and would run unrestricted. Set TMPDIR (TEMP on Windows) to a folder " +
      "without a comma for career-ops.",
  );
}
