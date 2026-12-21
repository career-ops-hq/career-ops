/**
 * opencode-fence.mjs — the environment half of fencing an OpenCode worker (#2507).
 *
 * cli-fencing.mjs decides what an OpenCode worker may do (opencodeFenceConfig)
 * and how the argv says so (fenceOpencodeArgs). That module is imported by a
 * client component, so it cannot read files or the environment. This one does.
 * It gives the run an agent with a random name, puts that agent's config in
 * the worker's OPENCODE_CONFIG_CONTENT, and refuses to start when OpenCode
 * would load something that could override it or that runs outside it.
 *
 * Nothing is written to disk. The fence is one environment variable of the
 * child process, so there is nothing to remove after a run that succeeds,
 * fails or is stopped.
 *
 * OpenCode reads its config in this order, each source merged over the ones
 * before (1.19.6 and 1.4.0 alike):
 *
 *  1. remote config from `.well-known/opencode` of providers logged in with
 *     `opencode auth login <url>`
 *  2. global files in ~/.config/opencode (config.json, opencode.json,
 *     opencode.jsonc, and a legacy TOML file named `config`)
 *  3. the file named by OPENCODE_CONFIG
 *  4. opencode.json(c) in the working folder and each parent up to the git root
 *  5. `.opencode` folders in the same places, ~/.opencode and OPENCODE_CONFIG_DIR
 *  6. OPENCODE_CONFIG_CONTENT, where the fence goes
 *  7. the config of the organization chosen in `opencode console`
 *  8. managed config set by an administrator: opencode.json(c) in a system
 *     folder, and on macOS a configuration profile
 *
 * Sources 1 to 5 cannot weaken the fence: the agent's own rules are checked
 * after theirs. They can still configure MCP servers, which the fence turns
 * off by name, so this module reads them to learn the names. They can also
 * load code into OpenCode (plugins and custom tools), which no rule covers,
 * so those refuse the run. Sources 7 and 8 are merged after the fence and
 * could turn those servers, language servers or formatters back on, so their
 * presence refuses the run, as does a remote config in source 1, which
 * career-ops cannot read without fetching it.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { opencodeFenceConfig } from "./cli-fencing.mjs";
import { assertOpencodeVersionSupported } from "./cli-fencing-probe.mjs";

/**
 * OpenCode prints this to stderr, then runs as its default `build` agent, when
 * `--agent` names an agent it did not load or one that is not a primary agent.
 */
const OPENCODE_AGENT_FALLBACK = /Falling back to default agent/;

/**
 * Environment flags that change what OpenCode can do and that the fence has
 * not been checked with. OPENCODE_EXPERIMENTAL turns on every experimental
 * feature at once, among them a code-execution tool, background subagents
 * and an LSP tool; the OPENCODE_EXPERIMENTAL_* flags turn them on one by one.
 * The ones listed in OPENCODE_SAFE_EXPERIMENTAL_FLAGS only tune numbers or
 * pick the web search backend, whose calls the rules still check.
 *
 * OPENCODE_AUTO_SHARE uploads every session to opencode.ai on 1.4.0 and wins
 * over `share: "disabled"` in config.
 */
const OPENCODE_SAFE_EXPERIMENTAL_FLAGS = Object.freeze([
  "OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX",
  "OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS",
  "OPENCODE_EXPERIMENTAL_EXA",
]);

/**
 * Is this environment flag on? OpenCode accepts several spellings of "true",
 * so anything other than a clear "false" counts as on.
 *
 * @param {string|undefined} value
 * @returns {boolean}
 */
function flagOn(value) {
  return !["", "0", "false", "no", "off", "n"].includes(String(value ?? "").trim().toLowerCase());
}

/**
 * Refuse environment variables that would replace the fence, override it or
 * turn on features it has not been checked with.
 *
 * @param {NodeJS.ProcessEnv} env
 */
export function assertOpencodeEnvSupported(env) {
  if (env.OPENCODE_CONFIG_CONTENT) {
    throw new Error(
      "OPENCODE_CONFIG_CONTENT is set in career-ops' environment. career-ops sets that variable itself to restrict " +
        "each OpenCode worker, which would drop your inline config without a word, so it will not start an OpenCode " +
        "worker. Move that config to a file (OPENCODE_CONFIG or ~/.config/opencode/opencode.json) instead.",
    );
  }
  if (flagOn(env.OPENCODE_AUTO_SHARE)) {
    throw new Error(
      "OPENCODE_AUTO_SHARE is set. It makes OpenCode upload each session to opencode.ai, which career-ops cannot " +
        "turn off for its workers, so it will not start an OpenCode worker while it is set.",
    );
  }
  const experimental = Object.keys(env)
    .filter((name) => /^OPENCODE_EXPERIMENTAL(?:_|$)/.test(name) && !OPENCODE_SAFE_EXPERIMENTAL_FLAGS.includes(name))
    .filter((name) => flagOn(env[name]))
    .sort();
  if (experimental.length > 0) {
    throw new Error(
      `${experimental.join(", ")} ${experimental.length === 1 ? "is" : "are"} set. Experimental OpenCode features ` +
        "add tools and change how they run, and career-ops has not checked its restrictions with them, so it will " +
        "not start an OpenCode worker while they are on.",
    );
  }
}

/**
 * @typedef {Object} OpencodePaths
 * @property {string} home - OpenCode's home folder (os.homedir() in OpenCode, or OPENCODE_TEST_HOME).
 * @property {string} config - The global config folder, ~/.config/opencode.
 * @property {string} data - The data folder, ~/.local/share/opencode: auth.json and the database.
 * @property {string|null} configDir - OPENCODE_CONFIG_DIR, resolved, or null.
 * @property {string|null} configFile - OPENCODE_CONFIG, resolved, or null.
 */

/**
 * Where OpenCode will look, worked out from the environment the worker runs
 * with. OpenCode uses the xdg-basedir folders on every platform, Windows
 * included, and a relative override is resolved against the working folder.
 *
 * An empty home refuses, as for Gemini: career-ops could not tell which
 * folders OpenCode reads.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} cwd
 * @param {NodeJS.Platform} [platform]
 * @returns {OpencodePaths}
 */
export function opencodePaths(env, cwd, platform = process.platform) {
  const key = platform === "win32" ? "USERPROFILE" : "HOME";
  const accountHome = Object.hasOwn(env, key) ? env[key] : os.userInfo().homedir;
  if (!accountHome) {
    throw new Error(`career-ops could not tell which home folder OpenCode would use (${key} is empty). Set ${key} for career-ops.`);
  }
  const home = path.resolve(cwd, accountHome);
  const resolve = (/** @type {string|undefined} */ value) => (value ? path.resolve(cwd, value) : null);
  return {
    home: resolve(env.OPENCODE_TEST_HOME) ?? home,
    config: path.join(resolve(env.XDG_CONFIG_HOME) ?? path.join(home, ".config"), "opencode"),
    data: path.join(resolve(env.XDG_DATA_HOME) ?? path.join(home, ".local", "share"), "opencode"),
    configDir: resolve(env.OPENCODE_CONFIG_DIR),
    configFile: resolve(env.OPENCODE_CONFIG),
  };
}

/**
 * OpenCode's Truncate.GLOB for this environment: `<data>/tool-output/*`.
 *
 * OpenCode allows every agent this folder unless the agent denies this exact
 * string, so it is built exactly as OpenCode builds it: XDG_DATA_HOME as
 * given (xdg-basedir does not resolve it), else the home folder's
 * .local/share, then `opencode`, then `tool-output`. The home folder is
 * os.homedir() in the worker: HOME, or USERPROFILE on Windows.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function opencodeToolOutputGlob(env, platform = process.platform) {
  const pathFor = platform === "win32" ? path.win32 : path.posix;
  const home = (platform === "win32" ? env.USERPROFILE : env.HOME) || os.userInfo().homedir;
  const data = env.XDG_DATA_HOME || pathFor.join(home, ".local", "share");
  return pathFor.join(data, "opencode", "tool-output", "*");
}

/**
 * The working folder and its parents, up to and including the git root, as
 * OpenCode walks them for project config. Without a git root, up to the top
 * of the file system.
 *
 * @param {string} cwd
 * @returns {string[]}
 */
export function opencodeProjectDirs(cwd) {
  const dirs = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (fs.existsSync(path.join(dir, ".git")) || path.dirname(dir) === dir) return dirs;
  }
}

/**
 * Walk JSON text outside strings: `visit` gets each character outside a
 * string with its index and returns what to emit; strings are copied as is.
 *
 * @param {string} text
 * @param {(c: string, i: number) => {emit: string, skip?: number}} visit
 * @returns {string}
 */
function mapOutsideStrings(text, visit) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
      continue;
    }
    const { emit, skip = 0 } = visit(c, i);
    out += emit;
    i += skip;
  }
  return out;
}

/**
 * Remove comments, then trailing commas, outside strings: the JSONC that
 * OpenCode's parser accepts.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripJsonc(text) {
  const noComments = mapOutsideStrings(text, (c, i) => {
    if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      return { emit: "\n", skip: (end === -1 ? text.length : end) - i };
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      return { emit: " ", skip: (end === -1 ? text.length : end + 1) - i };
    }
    return { emit: c };
  });
  return mapOutsideStrings(noComments, (c, i) => {
    if (c !== ",") return { emit: c };
    const next = noComments.slice(i + 1).trimStart()[0];
    return { emit: next === "}" || next === "]" ? "" : c };
  });
}

/**
 * Does this path exist? Only "not there" answers no: any other failure to
 * look throws, because career-ops cannot tell what OpenCode would find.
 *
 * @param {string} file
 * @returns {boolean}
 */
function exists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw new Error(`career-ops could not check ${file} for OpenCode config: ${/** @type {Error} */ (error).message}.`);
  }
}

/**
 * Apply OpenCode's `{env:NAME}` and `{file:path}` substitutions to config
 * text, as OpenCode does before parsing it. `{env:...}` is replaced as is,
 * so it can add whole keys; `{file:...}` is replaced with the file's trimmed
 * contents, escaped for a JSON string, except on a line that starts with `//`.
 * A file that cannot be read becomes empty here; OpenCode refuses to start
 * with such a config, so nothing it would load is missed.
 *
 * @param {string} text
 * @param {{env: NodeJS.ProcessEnv, dir: string, home: string}} context
 * @returns {string}
 */
export function substituteOpencodeVariables(text, { env, dir, home }) {
  const withEnv = text.replace(/\{env:([^}]+)\}/g, (_, name) => env[name] || "");
  return withEnv.replace(/\{file:[^}]+\}/g, (token, offset) => {
    const lineStart = withEnv.lastIndexOf("\n", offset - 1) + 1;
    if (withEnv.slice(lineStart, offset).trimStart().startsWith("//")) return token;
    let file = token.slice("{file:".length, -1);
    if (file.startsWith("~/")) file = path.join(home, file.slice(2));
    let content = "";
    try {
      content = fs.readFileSync(path.isAbsolute(file) ? file : path.resolve(dir, file), "utf8").trim();
    } catch {
      /* OpenCode exits on a missing file */
    }
    return JSON.stringify(content).slice(1, -1);
  });
}

/**
 * @typedef {Object} OpencodeConfigLayer
 * @property {string} file
 * @property {Record<string, any>} config
 */

/**
 * Read one OpenCode config file. Null when it does not exist. A file that
 * exists but cannot be read or parsed refuses the run: career-ops cannot
 * tell which MCP servers it configures.
 *
 * @param {string} file
 * @param {{env: NodeJS.ProcessEnv, home: string}} context
 * @returns {OpencodeConfigLayer|null}
 */
function readOpencodeConfigFile(file, { env, home }) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw new Error(`career-ops could not read the OpenCode config file ${file}: ${/** @type {Error} */ (error).message}.`);
  }
  let config;
  try {
    config = JSON.parse(stripJsonc(substituteOpencodeVariables(text, { env, dir: path.dirname(file), home })));
  } catch {
    // Not the parser's message: V8 quotes the text it failed on, and that text
    // has {env:} and {file:} values substituted in, which can be secrets. The
    // message travels back to the web client.
    throw new Error(`career-ops could not parse the OpenCode config file ${file} as JSON or JSONC (after OpenCode's {env:} and {file:} substitution).`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`The OpenCode config file ${file} does not hold a JSON object; career-ops cannot tell what it configures.`);
  }
  return { file, config };
}

/**
 * The folders OpenCode loads `.opencode`-style content from: config files,
 * agents, commands, plugins and custom tools. The global config folder,
 * every `.opencode` folder in the project walk, ~/.opencode and
 * OPENCODE_CONFIG_DIR.
 *
 * @param {OpencodePaths} paths
 * @param {string} cwd
 * @returns {string[]}
 */
export function opencodeConfigDirectories(paths, cwd) {
  const dirs = [
    paths.config,
    ...opencodeProjectDirs(cwd).map((dir) => path.join(dir, ".opencode")),
    path.join(paths.home, ".opencode"),
    ...(paths.configDir ? [paths.configDir] : []),
  ];
  return [...new Set(dirs)];
}

/**
 * Every OpenCode config file the worker's OpenCode would read before
 * OPENCODE_CONFIG_CONTENT, parsed. A file read here that OpenCode would skip
 * only adds MCP server names to turn off.
 *
 * @param {{env: NodeJS.ProcessEnv, cwd: string, paths: OpencodePaths}} options
 * @returns {OpencodeConfigLayer[]}
 */
export function readOpencodeConfigLayers({ env, cwd, paths }) {
  const files = [
    ...["config.json", "opencode.json", "opencode.jsonc"].map((name) => path.join(paths.config, name)),
    ...(paths.configFile ? [paths.configFile] : []),
    ...opencodeProjectDirs(cwd).flatMap((dir) => [path.join(dir, "opencode.jsonc"), path.join(dir, "opencode.json")]),
    ...opencodeConfigDirectories(paths, cwd).flatMap((dir) => [path.join(dir, "opencode.json"), path.join(dir, "opencode.jsonc")]),
  ];
  return [...new Set(files)]
    .map((file) => readOpencodeConfigFile(file, { env, home: paths.home }))
    .filter((layer) => layer !== null);
}

/**
 * The names of every MCP server the layers configure, for the fence to turn
 * off. A name that itself holds `{env:` or `{file:` refuses: OpenCode would
 * substitute it again inside OPENCODE_CONFIG_CONTENT, and the server would
 * keep its own name and start.
 *
 * @param {OpencodeConfigLayer[]} layers
 * @returns {string[]}
 */
export function opencodeMcpServerNames(layers) {
  const names = new Set();
  for (const { file, config } of layers) {
    const servers = config.mcp;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) continue;
    for (const name of Object.keys(servers)) {
      if (/\{(?:env|file):/.test(name)) {
        throw new Error(
          `The OpenCode config file ${file} names an MCP server ${JSON.stringify(name)}, which career-ops cannot ` +
            "turn off reliably, so it will not start an OpenCode worker. Rename that server.",
        );
      }
      names.add(name);
    }
  }
  return [...names].sort();
}

/** The config-folder subfolders whose `.js` and `.ts` files OpenCode imports at startup. */
const OPENCODE_CODE_FOLDERS = Object.freeze([
  { pattern: /^tools?$/i, kind: "custom tool" },
  { pattern: /^plugins?$/i, kind: "plugin" },
]);

/**
 * Refuse while a config folder holds custom tools or plugin files.
 *
 * OpenCode imports every `.js` and `.ts` file in the `tool`, `tools`,
 * `plugin` and `plugins` folders of its config folders when it starts, so
 * the code in those files runs in the OpenCode process, outside the
 * permission rules. `--pure` does not stop it: OpenCode 1.4.0 and 1.19.6
 * import custom tools with or without it, and 1.19.6 imports plugin files
 * too, because `run` reads the option only after the plugin loader has
 * looked for it. The rules deny the tools such files add, but not the code
 * they run.
 *
 * Matched without regard to case, so a case-insensitive file system cannot
 * hide one.
 *
 * @param {string[]} dirs - opencodeConfigDirectories(...)
 */
export function assertNoOpencodeCodeFiles(dirs) {
  for (const dir of dirs) {
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw new Error(`career-ops could not check the OpenCode config folder ${dir} for plugins and custom tools: ${/** @type {Error} */ (error).message}.`);
    }
    for (const { pattern, kind } of OPENCODE_CODE_FOLDERS) {
      for (const sub of entries.filter((name) => pattern.test(name))) {
        let files;
        try {
          files = fs.readdirSync(path.join(dir, sub));
        } catch (error) {
          if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOTDIR") continue;
          throw new Error(`career-ops could not check ${path.join(dir, sub)} for OpenCode ${kind}s: ${/** @type {Error} */ (error).message}.`);
        }
        const file = files.find((name) => /\.(?:js|ts)$/i.test(name));
        if (file !== undefined) {
          throw new Error(
            `OpenCode would load the ${kind} ${path.join(dir, sub, file)}. OpenCode runs the code in ${kind} files ` +
              "when it starts, outside the restrictions career-ops sets for each worker, so career-ops will not start " +
              `an OpenCode worker while that folder holds one. Choose another CLI in Config, or move the ${kind} out.`,
          );
        }
      }
    }
  }
}

/**
 * Refuse while a config file lists plugins.
 *
 * A `plugin` entry names an npm package or a file that OpenCode loads into
 * its own process. `--pure` is meant to skip them, and the fence passes it,
 * but OpenCode 1.19.6 loads plugin files with `--pure` set (see
 * assertNoOpencodeCodeFiles), so career-ops does not rely on it.
 *
 * @param {OpencodeConfigLayer[]} layers
 */
export function assertNoOpencodePlugins(layers) {
  const layer = layers.find(({ config }) => Array.isArray(config.plugin) ? config.plugin.length > 0 : config.plugin != null);
  if (!layer) return;
  throw new Error(
    `The OpenCode config file ${layer.file} loads plugins. Plugins run their own code inside OpenCode, outside the ` +
      "restrictions career-ops sets for each worker, so career-ops will not start an OpenCode worker while any are " +
      "configured. Choose another CLI in Config, or remove them from that file.",
  );
}

/**
 * Refuse while a legacy TOML global config exists. OpenCode converts it to
 * config.json on its next start, and career-ops does not read TOML.
 *
 * @param {OpencodePaths} paths
 */
export function assertNoOpencodeLegacyConfig(paths) {
  const legacy = path.join(paths.config, "config");
  if (!exists(legacy)) return;
  throw new Error(
    `OpenCode has a legacy config file at ${legacy}, which career-ops cannot read. Run \`opencode\` once to convert ` +
      "it to config.json, then start this again.",
  );
}

/**
 * Where an administrator puts managed OpenCode config on this platform.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function opencodeManagedConfigDir(env, platform = process.platform) {
  if (env.OPENCODE_TEST_MANAGED_CONFIG_DIR) return env.OPENCODE_TEST_MANAGED_CONFIG_DIR;
  if (platform === "darwin") return "/Library/Application Support/opencode";
  if (platform === "win32") return path.win32.join(env.ProgramData || "C:\\ProgramData", "opencode");
  return "/etc/opencode";
}

/**
 * The macOS configuration profiles OpenCode reads managed config from.
 *
 * @returns {string[]}
 */
function opencodeManagedPlists() {
  let user = "user";
  try {
    user = os.userInfo().username || "user";
  } catch {
    /* OpenCode falls back to the same name */
  }
  return [
    path.posix.join("/Library/Managed Preferences", user, "ai.opencode.managed.plist"),
    "/Library/Managed Preferences/ai.opencode.managed.plist",
  ];
}

/**
 * Refuse while an administrator has set managed OpenCode config. OpenCode
 * merges it after OPENCODE_CONFIG_CONTENT, so it could turn back on what the
 * fence turns off. career-ops leaves it alone and does not start a worker it
 * cannot vouch for.
 *
 * @param {{managedDir: string, platform?: NodeJS.Platform, plists?: string[]}} options
 */
export function assertNoOpencodeManagedConfig({ managedDir, platform = process.platform, plists = opencodeManagedPlists() }) {
  const files = [
    path.join(managedDir, "opencode.json"),
    path.join(managedDir, "opencode.jsonc"),
    ...(platform === "darwin" ? plists : []),
  ];
  const found = files.find((file) => exists(file));
  if (found === undefined) return;
  throw new Error(
    `OpenCode has managed config at ${found}. OpenCode applies it after the restrictions career-ops sets for each ` +
      "worker, so it could override them, and career-ops will not start an OpenCode worker on this machine. " +
      "Choose another CLI in Config.",
  );
}

/**
 * Refuse while OpenCode would fetch remote config at startup: a provider
 * logged in with `opencode auth login <url>` (an auth entry of type
 * "wellknown"), from OPENCODE_AUTH_CONTENT or auth.json. career-ops cannot
 * see what that config sets without fetching it.
 *
 * @param {{env: NodeJS.ProcessEnv, paths: OpencodePaths}} options
 */
export function assertNoOpencodeRemoteConfig({ env, paths }) {
  const sources = [];
  if (env.OPENCODE_AUTH_CONTENT) sources.push({ name: "OPENCODE_AUTH_CONTENT", text: env.OPENCODE_AUTH_CONTENT });
  const authFile = path.join(paths.data, "auth.json");
  try {
    sources.push({ name: authFile, text: fs.readFileSync(authFile, "utf8") });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") {
      throw new Error(`career-ops could not read OpenCode's ${authFile}: ${/** @type {Error} */ (error).message}.`);
    }
  }
  for (const { name, text } of sources) {
    let auth;
    try {
      auth = JSON.parse(text);
    } catch {
      throw new Error(`career-ops could not parse OpenCode's ${name}, so it cannot tell whether OpenCode loads remote config.`);
    }
    const entries = auth && typeof auth === "object" ? Object.entries(auth) : [];
    const remote = entries.find(([, value]) => value && typeof value === "object" && value.type === "wellknown");
    if (remote) {
      throw new Error(
        `OpenCode is logged in to ${remote[0]} (${name}), which gives it remote config at every start. OpenCode ` +
          "applies that config before career-ops can see it, so career-ops will not start an OpenCode worker. " +
          `Log out with \`opencode auth logout\`, or choose another CLI in Config.`,
      );
    }
  }
}

/**
 * The OpenCode databases that may hold a console login: opencode.db, or
 * opencode-<channel>.db for a prerelease channel, or OPENCODE_DB.
 *
 * @param {{env: NodeJS.ProcessEnv, paths: OpencodePaths}} options
 * @returns {string[]}
 */
export function opencodeDatabases({ env, paths }) {
  if (env.OPENCODE_DB) {
    if (env.OPENCODE_DB === ":memory:") return [];
    return [path.isAbsolute(env.OPENCODE_DB) ? env.OPENCODE_DB : path.join(paths.data, env.OPENCODE_DB)];
  }
  let names;
  try {
    names = fs.readdirSync(paths.data);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return [];
    throw new Error(`career-ops could not list OpenCode's data folder ${paths.data}: ${/** @type {Error} */ (error).message}.`);
  }
  return names.filter((name) => /^opencode(?:-[A-Za-z0-9._-]+)?\.db$/.test(name)).map((name) => path.join(paths.data, name));
}

/**
 * Refuse while OpenCode is logged in to an organization with `opencode
 * console`. OpenCode then fetches that organization's config at every start
 * and merges it after OPENCODE_CONFIG_CONTENT.
 *
 * The login is a row in OpenCode's SQLite database. It is opened read-only
 * with node:sqlite. A database that exists but cannot be read refuses.
 *
 * @param {string[]} databases - opencodeDatabases(...)
 */
export function assertNoOpencodeConsoleOrg(databases) {
  const existing = databases.filter((file) => exists(file));
  if (existing.length === 0) return;
  /** @type {any} */
  const sqlite = process.getBuiltinModule?.("node:sqlite");
  if (!sqlite?.DatabaseSync) {
    throw new Error(
      `career-ops cannot read OpenCode's database (${existing[0]}) in this version of Node, so it cannot tell ` +
        "whether OpenCode loads an organization's config. Update Node, or choose another CLI in Config.",
    );
  }
  for (const file of existing) {
    let db;
    let org;
    try {
      db = new sqlite.DatabaseSync(file, { readOnly: true });
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'account_state'").get();
      org = table
        ? db.prepare("SELECT active_org_id FROM account_state WHERE active_org_id IS NOT NULL AND active_org_id != '' LIMIT 1").get()
        : undefined;
    } catch (error) {
      throw new Error(
        `career-ops could not read OpenCode's database ${file}: ${/** @type {Error} */ (error).message}. ` +
          "It will not start an OpenCode worker without knowing whether OpenCode loads an organization's config.",
      );
    } finally {
      try {
        db?.close();
      } catch {
        /* already closed */
      }
    }
    if (org) {
      throw new Error(
        "OpenCode is logged in to an organization (`opencode console`), whose config it loads at every start, after " +
          "the restrictions career-ops sets for each worker. career-ops will not start an OpenCode worker while it is. " +
          "Log out of the console in OpenCode, or choose another CLI in Config.",
      );
    }
  }
}

/**
 * Stop an OpenCode worker that is not running as the fence agent.
 *
 * If OpenCode does not find the agent `--agent` names, it prints a warning
 * and carries on as its `build` agent, which can do everything. That should
 * not happen, since the agent is in OPENCODE_CONFIG_CONTENT, but a later
 * release could load agents differently. OpenCode prints the warning before
 * its first model request, and the worker is killed as soon as it arrives:
 * a race with the model's first reply, with a whole model round trip to win,
 * as watchGeminiPolicyLoad is.
 *
 * @param {import("node:child_process").ChildProcess} child
 */
export function watchOpencodeAgent(child) {
  if (!child.stderr) return;
  let tail = "";
  const onData = (/** @type {Buffer|string} */ chunk) => {
    const text = tail + String(chunk);
    if (!OPENCODE_AGENT_FALLBACK.test(text)) {
      tail = text.slice(-512);
      return;
    }
    child.stderr?.off("data", onData);
    child.kill("SIGKILL");
  };
  child.stderr.on("data", onData);
}

/**
 * @typedef {Object} OpencodeFence
 * @property {string} agentName - The agent to pass to fenceArgs as opencodeAgent.
 * @property {NodeJS.ProcessEnv} env - The environment to spawn OpenCode with.
 */

/**
 * Check that OpenCode will apply a fence, then build it.
 *
 * The agent name is random per run, so no config file can define the same
 * agent and add rules after the fence's.
 *
 * The environment pins PWD to the working folder. `opencode run` takes its
 * project folder from PWD before process.cwd(), and a child inherits the
 * server's PWD. Without the pin OpenCode would load the config of the folder
 * the server was started in, and treat the worker's own folder as outside
 * the project.
 *
 * @param {{binPath: string, capabilities: import("./worker-capabilities.mjs").Capabilities, env?: NodeJS.ProcessEnv, cwd?: string, platform?: NodeJS.Platform, managedDir?: string, plists?: string[]}} options
 * @returns {OpencodeFence}
 */
export function prepareOpencodeFence({
  binPath,
  capabilities,
  env = process.env,
  cwd = process.cwd(),
  platform = process.platform,
  managedDir = opencodeManagedConfigDir(env, platform),
  plists,
}) {
  assertOpencodeEnvSupported(env);
  assertOpencodeVersionSupported(binPath, env);
  const folder = path.resolve(cwd);
  const paths = opencodePaths(env, folder, platform);
  assertNoOpencodeManagedConfig({ managedDir, platform, ...(plists ? { plists } : {}) });
  assertNoOpencodeRemoteConfig({ env, paths });
  assertNoOpencodeConsoleOrg(opencodeDatabases({ env, paths }));
  assertNoOpencodeLegacyConfig(paths);
  assertNoOpencodeCodeFiles(opencodeConfigDirectories(paths, folder));
  const layers = readOpencodeConfigLayers({ env, cwd: folder, paths });
  assertNoOpencodePlugins(layers);
  const mcpServerNames = opencodeMcpServerNames(layers);

  const agentName = `career-ops-${crypto.randomBytes(8).toString("hex")}`;
  const config = opencodeFenceConfig(capabilities, { agentName, mcpServerNames, toolOutputGlob: opencodeToolOutputGlob(env, platform) });
  return {
    agentName,
    env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config), PWD: folder },
  };
}
