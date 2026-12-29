import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { resolveCodeRoot } from "./core/code-root.mjs";
import { fenceArgs } from "./cli-fencing.mjs";
import { assertPiVersionSupported } from "./cli-fencing-probe.mjs";
import { prepareCliLaunch } from "./cli-launch.mjs";
import { prepareGeminiFence, watchGeminiPolicyLoad } from "./gemini-fence.mjs";
import { prepareOpencodeFence, watchOpencodeAgent } from "./opencode-fence.mjs";
import { withSavedProviderEnv } from "./saved-provider-env.mjs";
import { withSpendTierModel } from "./spend-tier-model.mjs";

// Plain .mjs (same pattern as tracker-table.mjs/clean-chips.mjs) so
// tests/lib/spawn-cli.test.mjs can import it directly under Node. Import it with the
// .mjs extension included (e.g. "@/lib/spawn-cli.mjs") — unlike .ts files,
// which TypeScript resolves without an extension, ESM specifiers for plain
// JS modules must be fully specified.

/**
 * Spawn a headless agent CLI with stdin closed, under the worker's permissions.
 *
 * CLIs such as `codex exec` read additional prompt text from stdin when a pipe
 * is left open. A web request never supplies that extra input, so leaving the
 * default pipe open makes Codex wait forever without producing stdout. This is
 * the ONLY spawn path for CLI-invoking routes — every call site should use it
 * instead of `node:child_process`'s `spawn` directly, so the fix can't drift.
 *
 * It also replaces the `stdio: ["ignore", ...]` the apply planners used to spell
 * for the same reason — one mechanism means one place for this to be right.
 * The options type omits `stdio` on purpose: stdout/stderr must stay pipes for
 * every caller's stream handlers, and TypeScript keeps `child.stdout` non-null
 * only under that contract. `stdin` is still optional-chained so an untyped
 * caller passing `stdio` anyway degrades safely (null stdin) instead of throwing.
 *
 * `fencing` is REQUIRED, and that is the point (#2507). Permission used to be
 * applied per route, so it reached only the one route that remembered — every
 * other CLI ran unrestricted. Demanding it here means a new route cannot spawn an
 * unfenced agent by omission: it does not compile. Declare what the worker needs
 * (worker-capabilities.mjs) and this translates it for whichever runtime the user
 * picked (cli-fencing.mjs); a runtime with no verified mechanism is passed
 * through untouched, and fencingReport() grades the run so the UI can say so
 * rather than pretending.
 *
 * The one thing that legitimately spawns a CLI without coming through here is
 * cli-fencing-probe.mjs, which runs `--help` (or `pi --version`) to ask whether
 * the binary supports the flags it would be fenced with. That executes no
 * prompt, no model and no tools, so there is nothing to fence — and it cannot
 * import this module anyway without making the two a cycle.
 *
 * Pi is version-checked here, before fencing, so no route can start a Pi older
 * than cli-fencing.mjs's PI_MIN_VERSION (see that constant for why).
 *
 * Gemini is prepared here for the same reason (gemini-fence.mjs): its fence is
 * a policy file that has to exist for exactly as long as the run does. It is
 * written before the spawn and removed when the child closes, or straight away
 * if the spawn throws.
 *
 * OpenCode is prepared here too (opencode-fence.mjs). Its fence is an agent
 * defined in the child's environment under a random name, so there is no file
 * to remove afterwards.
 *
 * @param {string} binPath
 * @param {string[]} args
 * @param {import("node:child_process").SpawnOptionsWithoutStdio} options
 * @param {{cliId: string, capabilities: import("./worker-capabilities.mjs").Capabilities}} fencing
 */
export function spawnHeadlessCli(binPath, args, options, fencing) {
  // Fail fast rather than spawn unfenced. Omitting `fencing` used to spread
  // `undefined` into nothing, leaving cliId undefined — which matches no fencer,
  // so the raw argv was spawned with no error at all. The docstring's "it does
  // not compile" holds only for the .ts call sites: `checkJs` is off, so a .mjs
  // caller gets no signal from tsc. A silently unrestricted agent is precisely
  // the outcome this parameter exists to prevent, so refuse to start.
  if (!fencing?.cliId || !fencing?.capabilities) {
    throw new Error(
      `spawnHeadlessCli: refusing to spawn ${binPath} without {cliId, capabilities}. ` +
        "Declare what the worker needs (worker-capabilities.mjs) so its permissions can be applied.",
    );
  }
  if (fencing.cliId === "pi") assertPiVersionSupported(binPath);
  const envOptions = withSavedProviderEnv(options);
  const gemini =
    fencing.cliId === "gemini"
      ? prepareGeminiFence({
          binPath,
          capabilities: fencing.capabilities,
          env: envOptions?.env ?? process.env,
          cwd: envOptions?.cwd ? String(envOptions.cwd) : process.cwd(),
        })
      : null;
  const opencode =
    fencing.cliId === "opencode"
      ? prepareOpencodeFence({
          binPath,
          capabilities: fencing.capabilities,
          env: envOptions?.env ?? process.env,
          cwd: envOptions?.cwd ? String(envOptions.cwd) : process.cwd(),
        })
      : null;
  const env = gemini?.env ?? opencode?.env;
  try {
    return spawnFenced(binPath, args, env ? { ...envOptions, env } : envOptions, fencing, gemini, opencode);
  } catch (error) {
    gemini?.cleanup();
    throw error;
  }
}

/**
 * @param {string} binPath
 * @param {string[]} args
 * @param {import("node:child_process").SpawnOptionsWithoutStdio} options
 * @param {{cliId: string, capabilities: import("./worker-capabilities.mjs").Capabilities}} fencing
 * @param {import("./gemini-fence.mjs").GeminiFence|null} gemini
 * @param {import("./opencode-fence.mjs").OpencodeFence|null} [opencode]
 */
function spawnFenced(binPath, args, options, fencing, gemini, opencode = null) {
  const { args: fencedArgs } = fenceArgs({
    ...fencing,
    args,
    geminiPolicyDir: gemini?.policyDir,
    opencodeAgent: opencode?.agentName,
  });
  // On Windows an npm-installed CLI is a script shim spawn() cannot run without a
  // shell, so launch the .js/.exe it wraps (a no-op elsewhere; cli-launch.mjs).
  // After fencing, so the fencers see the CLI's own argv rather than node's.
  let launch = prepareCliLaunch(binPath, fencedArgs);
  // windowsHide: on Windows a child attaches to the parent's console. A
  // long-lived dev server whose console has gone stale then kills EVERY child
  // at DLL init with 0xC0000142 (STATUS_DLL_INIT_FAILED), in ~20 ms and with no
  // output at all; the same spawn with windowsHide (CREATE_NO_WINDOW) succeeds.
  // Nothing spawned here needs a console, so never inherit one. Set after the
  // caller's options so no caller can opt back in. No-op on POSIX (#3809).
  // POSIX: a detached child leads its own group, so Stop can signal that
  // group. A normal child shares the server's group, and signalling that
  // group would kill the server. Windows has no such group kill here, and
  // detached would open a console, so it stays off there.
  const detached = process.platform !== "win32";
  // windowsHide stays in this call. The launch census reads the argument
  // text, and a variable would look like the child can inherit the console.
  // The model for the user's spend_tier (spend-tier-model.mjs); Claude Code only.
  const spawnOptions = withSpendTierModel(fencing.cliId, options);
  // With a fallback token set, a usage-limited claude call retries once on it
  // (lib/claude-fallback.mjs). POSIX only.
  if (fencing.cliId === "claude" && detached && (spawnOptions?.env ?? process.env).CLAUDE_CODE_OAUTH_TOKEN_FALLBACK) {
    const wrapper = path.join(/* turbopackIgnore: true */ resolveCodeRoot(process.cwd(), process.env), "scripts", `claude-fallback${".mjs"}`);
    // A web-only update can leave an older core without the script.
    if (existsSync(/* turbopackIgnore: true */ wrapper)) launch = { command: process.execPath, args: [wrapper, launch.command, ...launch.args] };
  }
  const child = spawn(launch.command, launch.args, { ...spawnOptions, windowsHide: true, detached });
  if (gemini) {
    // "close" follows "error" when the binary cannot be started, so this one
    // listener covers both. Gemini reads the policy at startup, and a container
    // sandbox reads it from the mount, so it is only safe to remove after exit.
    child.once("close", gemini.cleanup);
  }
  child.stdin?.end();
  const stopRequested = armCliStop(child, { ...spawnOptions, windowsHide: true, detached });
  closeOutputAfterExit(child, stopRequested);
  // After armCliStop, so its kill reaches the whole group.
  if (gemini) watchGeminiPolicyLoad(child);
  if (opencode) watchOpencodeAgent(child);
  return child;
}

/**
 * Spawn a non-prompt CLI command (such as an interactive `auth login` flow)
 * through the shared Windows-shim and console-hiding boundary without agent
 * fencing or closing stdin prematurely.
 *
 * @param {string} binPath
 * @param {string[]} args
 * @param {import("node:child_process").SpawnOptions} [options]
 */
export function spawnDetachedCli(binPath, args, options = {}) {
  const launch = prepareCliLaunch(binPath, args);
  const detached = process.platform !== "win32";
  return spawn(launch.command, launch.args, {
    ...options,
    stdio: options.stdio ?? "ignore",
    windowsHide: true,
    detached,
  });
}

// A CLI can trap SIGTERM and keep writing after Stop. The routes only call
// kill("SIGTERM"). Follow it with SIGKILL. The child is detached on POSIX,
// so it leads its own group and the group goes too.
const CLI_STOP_GRACE_MS = 5_000;

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {import("node:child_process").SpawnOptionsWithoutStdio} [options]
 * @returns {() => boolean} whether a stop was requested
 */
function armCliStop(child, options) {
  let stopRequested = false;
  if (typeof child.kill !== "function") return () => stopRequested;
  const originalKill = child.kill.bind(child);
  /** @type {ReturnType<typeof setTimeout> | null} */
  let force = null;

  const signal = (name) => {
    if (options?.detached && child.pid && process.platform !== "win32") {
      try {
        process.kill(-child.pid, name);
        return true;
      } catch {
        // The group is already gone. Try the child itself.
      }
    }
    try {
      return originalKill(name);
    } catch {
      return false;
    }
  };

  child.kill = (code) => {
    stopRequested = true;
    const name = code == null ? "SIGTERM" : code;
    if (name === "SIGKILL" || name === 9) {
      if (force) clearTimeout(force);
      force = null;
      return signal("SIGKILL");
    }
    const sent = signal(name);
    if ((name === "SIGTERM" || name === 15) && sent && !force) {
      force = setTimeout(() => {
        force = null;
        signal("SIGKILL");
      }, CLI_STOP_GRACE_MS);
      force.unref?.();
      child.once?.("exit", () => {
        // A detached Stop signals the group. The leader can die from SIGTERM
        // while a descendant that ignores it is still in the group. Clearing
        // the timer here would leave that descendant running.
        if (options?.detached) return;
        if (force) clearTimeout(force);
        force = null;
      });
    }
    return sent;
  };
  return () => stopRequested;
}

// Every route takes the child's "close" as the end of a run, and "close" also
// waits for each process that inherited stdout or stderr. A helper the CLI left
// running (an MCP server, a dev server) kept a finished run open, its report
// unsaved. So once the CLI has exited by itself and its output has been quiet
// for a moment, close our end: "close" then fires with the CLI's exit code.
// On POSIX the helper is stopped too. It used to end with the run's time limit,
// whose timer the routes clear on "close".
const CLI_OUTPUT_QUIET_MS = 1_000;
// For a helper that keeps printing.
const CLI_OUTPUT_MAX_MS = 5_000;

/**
 * @param {import("node:child_process").ChildProcess} child
 * @param {() => boolean} stopRequested
 */
function closeOutputAfterExit(child, stopRequested) {
  child.once?.("exit", () => {
    // After a stop, the process that exited can be a launcher whose CLI is still
    // writing. The run route keeps the tracker locked until "close" for that
    // case, so leave it to the real one. A stop that comes after
    // this exit does not count: closing the tab sends one, and a helper outside the
    // CLI's group would hold the tracker again.
    if (stopRequested()) return;
    const outputs = [child.stdout, child.stderr];
    const end = () => {
      for (const output of outputs) output?.destroy();
      child.kill?.("SIGTERM"); // what is left of the CLI's process group
    };
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let quiet;
    /** @type {ReturnType<typeof setImmediate> | undefined} */
    let last;
    /** @type {ReturnType<typeof setImmediate> | undefined} */
    let forced;
    const wait = () => {
      clearTimeout(quiet);
      clearImmediate(last);
      // Node runs a due timer before it reads the pipe. The extra step lets
      // output that arrived while the event loop was busy be read first.
      quiet = setTimeout(() => { last = setImmediate(end); }, CLI_OUTPUT_QUIET_MS);
    };
    // The same extra step, with its own handle: new output must not call this off.
    const max = setTimeout(() => { forced = setImmediate(end); }, CLI_OUTPUT_MAX_MS);
    for (const output of outputs) output?.on("data", wait);
    wait();
    child.once("close", () => {
      clearTimeout(max);
      clearTimeout(quiet);
      clearImmediate(last);
      clearImmediate(forced);
    });
  });
}
