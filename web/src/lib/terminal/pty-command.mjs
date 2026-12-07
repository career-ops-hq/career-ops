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
 * May this server offer a terminal?
 *
 * A terminal is arbitrary command execution as the user. The request guard
 * (origin-guard.mjs) stops browser-borne attacks, but it cannot stop a LAN
 * client that spells `Host: localhost` — only a loopback bind does that. So the
 * terminal refuses outright whenever CAREER_OPS_WEB_ALLOWED_HOSTS opens the
 * server to any non-loopback host, and it can be switched off entirely with
 * CAREER_OPS_WEB_TERMINAL=0.
 *
 * @param {{platform: string, env: Record<string, string|undefined>}} input
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function terminalAvailability({ platform, env }) {
  if ((env.CAREER_OPS_WEB_TERMINAL || "").trim() === "0") {
    return { ok: false, reason: "The terminal is turned off (CAREER_OPS_WEB_TERMINAL=0)." };
  }
  const exposed = [...parseAllowedHosts(env.CAREER_OPS_WEB_ALLOWED_HOSTS)].filter((h) => !isLoopbackHost(h));
  if (exposed.length > 0) {
    return {
      ok: false,
      reason:
        `The terminal is only available when the dashboard is reachable from this computer alone. ` +
        `CAREER_OPS_WEB_ALLOWED_HOSTS opens it to ${exposed.join(", ")}.`,
    };
  }
  if (platform !== "darwin" && platform !== "linux") {
    return { ok: false, reason: "The in-browser terminal needs macOS or Linux. On Windows, use a terminal window." };
  }
  return { ok: true };
}

/** Login / status commands for the CLIs that have a non-interactive spelling. */
const CLI_COMMANDS = {
  claude: { login: ["auth", "login"], status: ["auth", "status", "--text"], logout: ["auth", "logout"] },
  codex: { login: ["login"], status: ["login", "status"], logout: ["logout"] },
};

/**
 * Turn a preset the page asks for into an argv. The page never sends an argv of
 * its own: it names a preset, and an unknown preset is refused.
 *
 * @param {{preset: string, cliBin?: string|null, cliId?: string, shell?: string}} input
 * @returns {{ok: true, argv: string[], label: string} | {ok: false, error: string}}
 */
export function resolvePreset({ preset, cliBin, cliId, shell }) {
  if (preset === "shell") {
    const sh = shell && shell.startsWith("/") ? shell : "/bin/zsh";
    return { ok: true, argv: [sh, "-l"], label: "Shell" };
  }
  if (preset === "login" || preset === "status" || preset === "logout" || preset === "open") {
    if (!cliBin) return { ok: false, error: `${cliId || "That CLI"} is not installed.` };
    if (preset === "open") return { ok: true, argv: [cliBin], label: cliId || "cli" };
    const sub = CLI_COMMANDS[cliId || ""]?.[preset];
    // CLIs with no login subcommand log in from their own interactive session.
    if (!sub) {
      return preset === "login"
        ? { ok: true, argv: [cliBin], label: `${cliId} login` }
        : { ok: false, error: `${cliId} has no ${preset} command.` };
    }
    return { ok: true, argv: [cliBin, ...sub], label: `${cliId} ${preset}` };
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
