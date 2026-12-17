// Pure decisions behind the CLI tab's terminal: whether the terminal may run at
// all, which command a preset starts, and how that command gets a real PTY.
//
// Why a terminal in a web page at all: an AI CLI that is logged out can only be
// fixed interactively (`claude auth login` prints a URL, waits for a pasted
// code). Without this, a dashboard user with no terminal habit is stuck.
//
// Why no native module: node-pty needs a compiler toolchain at install time.
// The `script(1)` utility that ships with macOS and util-linux allocates the PTY
// for us; the child sees a real terminal, so interactive CLIs (Ink TUIs, login
// prompts) behave as they do in Terminal.app. Windows has no `script`, so the
// terminal reports itself unsupported there instead of half-working.
//
// Kept free of node imports so `node --test` exercises every branch directly.

import { isLoopbackHost, parseAllowedHosts } from "../origin-guard.mjs";

/**
 * Set to "1" by the launcher (server.mjs, through bind-host.mjs nextChildEnv)
 * when the run carried its own -H/--hostname. Spelled out here rather than
 * imported: this file stays free of node imports, and bind-host.mjs pulls in
 * node:net. A test keeps the two spellings equal.
 */
export const HOST_FLAG_ENV = "CAREER_OPS_WEB_HOST_FLAG";

/**
 * May this server run a terminal at all?
 *
 * A terminal is command execution as the user. The request guard
 * (origin-guard.mjs) stops browser-borne attacks, but it cannot stop a LAN
 * client that spells `Host: localhost` — only a loopback bind does that. So the
 * terminal refuses outright whenever CAREER_OPS_WEB_ALLOWED_HOSTS opens the
 * server to any non-loopback host, or the run supplied its own -H/--hostname
 * (whose value this layer cannot see).
 *
 * This is the gate for the login and status presets. The free-form presets
 * (a shell, or a CLI's own session) need `freeTerminalEnabled` as well.
 *
 * @param {{platform: string, env: Record<string, string|undefined>}} input
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function terminalAvailability({ platform, env }) {
  const exposed = [...parseAllowedHosts(env.CAREER_OPS_WEB_ALLOWED_HOSTS)].filter((h) => !isLoopbackHost(h));
  if (exposed.length > 0) {
    return {
      ok: false,
      reason:
        `The terminal is only available when the dashboard is reachable from this computer alone. ` +
        `CAREER_OPS_WEB_ALLOWED_HOSTS opens it to ${exposed.join(", ")}.`,
    };
  }
  // A caller's own -H/--hostname moves the bind without touching the allow-list,
  // and nothing here can read the value back (see bind-host.mjs hasHostFlag). The
  // launcher marks the run, and the terminal stays off rather than guess.
  if ((env[HOST_FLAG_ENV] || "").trim() === "1") {
    return {
      ok: false,
      reason:
        `The terminal is off because the dashboard was started with -H/--hostname, so it may be reachable ` +
        `from your network. Start it without that flag; CAREER_OPS_WEB_ALLOWED_HOSTS is how to open it up.`,
    };
  }
  if (platform !== "darwin" && platform !== "linux") {
    return { ok: false, reason: "The in-browser terminal needs macOS or Linux. On Windows, use a terminal window." };
  }
  return { ok: true };
}

/** Presets that give the page an open-ended session, not one fixed command. */
const FREE_PRESETS = new Set(["shell", "open"]);

/** @param {string} preset */
export function isFreePreset(preset) {
  return FREE_PRESETS.has(preset);
}

/**
 * Opt-in for the open-ended presets: a shell and a CLI's own session. Off unless
 * CAREER_OPS_WEB_TERMINAL=1. Log in and Status do not need it, except where a CLI
 * has no login subcommand and Log in would open its own session (`resolvePreset`
 * marks that result `free`).
 *
 * @param {Record<string, string|undefined>} env
 * @returns {boolean}
 */
export function freeTerminalEnabled(env) {
  return (env.CAREER_OPS_WEB_TERMINAL || "").trim() === "1";
}

export const FREE_TERMINAL_OFF_REASON =
  "The shell, Open and a CLI's own login session are off by default. " +
  "Set CAREER_OPS_WEB_TERMINAL=1 and restart the dashboard to turn them on.";

/** Login / status commands for the CLIs that have a non-interactive spelling. */
const CLI_COMMANDS = {
  claude: { login: ["auth", "login"], status: ["auth", "status", "--text"], logout: ["auth", "logout"] },
  codex: { login: ["login"], status: ["login", "status"], logout: ["logout"] },
};

/**
 * Turn a preset the page asks for into an argv. The page never sends an argv of
 * its own: it names a preset, and an unknown preset is refused.
 *
 * `free` marks a result that starts an open-ended session (a shell, a CLI's own
 * session) rather than one fixed command. It is the caller's cue to require
 * `freeTerminalEnabled`, and it is read off the resolved command rather than the
 * preset name: the login fallback below is named `login` but runs a bare
 * interactive CLI, exactly what `open` runs.
 *
 * @param {{preset: string, cliBin?: string|null, cliId?: string, shell?: string}} input
 * @returns {{ok: true, argv: string[], label: string, free: boolean} | {ok: false, error: string}}
 */
export function resolvePreset({ preset, cliBin, cliId, shell }) {
  if (preset === "shell") {
    const sh = shell && shell.startsWith("/") ? shell : "/bin/zsh";
    return { ok: true, argv: [sh, "-l"], label: "Shell", free: true };
  }
  if (preset === "login" || preset === "status" || preset === "logout" || preset === "open") {
    if (!cliBin) return { ok: false, error: `${cliId || "That CLI"} is not installed.` };
    if (preset === "open") return { ok: true, argv: [cliBin], label: cliId || "cli", free: true };
    const sub = CLI_COMMANDS[cliId || ""]?.[preset];
    // CLIs with no login subcommand log in from their own interactive session.
    // That is the same open-ended session Open starts, so it is `free` too.
    if (!sub) {
      return preset === "login"
        ? { ok: true, argv: [cliBin], label: `${cliId} login`, free: true }
        : { ok: false, error: `${cliId} has no ${preset} command.` };
    }
    return { ok: true, argv: [cliBin, ...sub], label: `${cliId} ${preset}`, free: false };
  }
  return { ok: false, error: `Unknown preset: ${String(preset)}` };
}

/** Which CLIs have a dedicated login command (the page shows a Log in button for all). */
export function hasStatusCommand(cliId) {
  return Boolean(CLI_COMMANDS[cliId]?.status);
}

function clamp(n, lo, hi, fallback) {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.min(hi, Math.max(lo, v));
}

/** POSIX single-quote one word. */
export function shellQuote(word) {
  return `'${String(word).replace(/'/g, `'\\''`)}'`;
}

/**
 * Wrap argv so it runs on a PTY of the given size.
 *
 * `script` starts the PTY at 0x0 when its own stdin is a pipe, and a TUI that
 * reads 0 columns renders nothing, so a tiny sh sets the size with `stty` and
 * then execs the real command. argv travels as sh positional parameters, never
 * spliced into the script text, so no argument is reparsed by a shell.
 *
 * macOS `script` calls tcgetattr on its stdin and aborts on anything but ENOTTY.
 * Node's stdio pipes are socketpairs, which answer EOPNOTSUPP, so on macOS the
 * input goes through `cat` into a real pipe. That pipeline only ends once `cat`
 * also does, which is never while the page holds stdin open, so the wrapper
 * reports `script`'s exit status on fd 3 (`exitFd`) and the caller tears the
 * process group down when it arrives.
 *
 * @returns {{file: string, args: string[], cols: number, rows: number, exitFd: boolean} | null}
 */
export function buildPtyCommand({ platform, argv, cols, rows }) {
  if (!Array.isArray(argv) || argv.length === 0) return null;
  const c = clamp(cols, 20, 500, 100);
  const r = clamp(rows, 5, 200, 30);
  const inner = `stty cols ${c} rows ${r} 2>/dev/null; exec "$@"`;
  const shArgv = ["/bin/sh", "-c", inner, "career-ops-term", ...argv];
  if (platform === "darwin") {
    const outer = `cat | { /usr/bin/script -q /dev/null "$@"; printf '%s\\n' "$?" >&3; }`;
    return { file: "/bin/sh", args: ["-c", outer, "career-ops-term", ...shArgv], cols: c, rows: r, exitFd: true };
  }
  if (platform === "linux") {
    // util-linux script takes the command as one string for `sh -c`, and
    // accepts a non-tty stdin, so no wrapper is needed.
    return {
      file: "script",
      args: ["-q", "-f", "-e", "-c", shArgv.map(shellQuote).join(" "), "/dev/null"],
      cols: c,
      rows: r,
      exitFd: false,
    };
  }
  return null;
}
