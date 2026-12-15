import { execFile } from "node:child_process";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { KNOWN, findBin } from "@/lib/clis";
import { freeTerminalEnabled, hasStatusCommand, terminalAvailability } from "./pty-command.mjs";

// Server-only glue for the CLI tab: availability, the environment a terminal
// starts with, and the per-CLI login status the page shows.

export function availability() {
  return terminalAvailability({ platform: process.platform, env: process.env });
}

/** Whether the shell and Open are switched on (CAREER_OPS_WEB_TERMINAL=1). */
export function freeEnabled(): boolean {
  return freeTerminalEnabled(process.env);
}

/** The engine checkout, so `node doctor.mjs` and friends run as in the docs. */
export function terminalCwd(): string {
  return resolveCodeRoot(process.cwd(), process.env);
}

/**
 * The server's env minus what belongs to Next. NODE_ENV=production in particular
 * would make an `npm install` typed in the terminal silently skip devDependencies.
 */
export function terminalEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === "NODE_ENV" || k === "PORT" || k.startsWith("__NEXT") || k.startsWith("NEXT_RUNTIME")) continue;
    env[k] = v;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env as NodeJS.ProcessEnv;
}

export type CliAuth = {
  id: string;
  name: string;
  installed: boolean;
  path: string | null;
  /** true / false when the CLI can tell us; null when it cannot or we could not ask. */
  loggedIn: boolean | null;
  detail: string | null;
  canCheckStatus: boolean;
};

function run(file: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 15000, env: terminalEnv(), maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      // null = the check did not run to a normal exit (timeout, signal, launch error).
      const errCode = err ? (err as { code?: unknown }).code : 0;
      const code = typeof errCode === "number" ? errCode : null;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

async function claudeStatus(bin: string): Promise<Pick<CliAuth, "loggedIn" | "detail">> {
  const r = await run(bin, ["auth", "status", "--json"]);
  try {
    const j = JSON.parse(r.stdout) as { loggedIn?: boolean; email?: string; subscriptionType?: string; authMethod?: string };
    if (typeof j.loggedIn !== "boolean") return { loggedIn: null, detail: null };
    if (!j.loggedIn) return { loggedIn: false, detail: null };
    const plan = j.subscriptionType ? ` · ${j.subscriptionType}` : "";
    return { loggedIn: true, detail: `${j.email ?? j.authMethod ?? "signed in"}${plan}` };
  } catch {
    return { loggedIn: null, detail: (r.stderr || r.stdout).trim().split("\n")[0] || null };
  }
}

async function codexStatus(bin: string): Promise<Pick<CliAuth, "loggedIn" | "detail">> {
  const r = await run(bin, ["login", "status"]);
  const text = `${r.stdout}\n${r.stderr}`.trim().split("\n")[0] || null;
  return { loggedIn: r.code === null ? null : r.code === 0, detail: text };
}

export async function cliAuthStatuses(): Promise<CliAuth[]> {
  return Promise.all(
    KNOWN.map(async (c) => {
      const bin = findBin(c.bin);
      const base: CliAuth = {
        id: c.id,
        name: c.name,
        installed: !!bin,
        path: bin,
        loggedIn: null,
        detail: null,
        canCheckStatus: hasStatusCommand(c.id),
      };
      if (!bin) return base;
      if (c.id === "claude") return { ...base, ...(await claudeStatus(bin)) };
      if (c.id === "codex") return { ...base, ...(await codexStatus(bin)) };
      return base;
    }),
  );
}
