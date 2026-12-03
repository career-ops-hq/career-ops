// In-memory registry of the CLI tab's terminal sessions.
//
// One Next server process serves every route, so a module-level registry is
// shared by the create / stream / input / close routes. It is pinned on
// globalThis because Next may evaluate this module once per route bundle.
//
// A session is a child process on a PTY (see pty-command.mjs) plus a bounded
// replay buffer, so a page that reloads or switches tabs reattaches and sees
// what it missed instead of a blank screen.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";

export const MAX_SESSIONS = 4;
export const BUFFER_MAX_CHARS = 256 * 1024;
export const IDLE_MS = 30 * 60 * 1000;
const EXITED_KEEP_MS = 10 * 60 * 1000;

/** @type {Map<string, any>} */
const registry = (globalThis.__careerOpsTerminals ??= new Map());

function emit(session, event) {
  for (const listener of session.listeners) {
    try {
      listener(event);
    } catch {
      /* a broken listener must not stop the others */
    }
  }
}

function pushOutput(session, data) {
  if (!data) return;
  session.seq += 1;
  session.chunks.push({ seq: session.seq, data });
  session.size += data.length;
  while (session.size > BUFFER_MAX_CHARS && session.chunks.length > 1) {
    session.size -= session.chunks.shift().data.length;
  }
  emit(session, { type: "output", seq: session.seq, data });
}

const EXIT_DRAIN_MS = 500;

function finish(session, code, signal) {
  if (session.exited) return;
  session.exited = { code, signal, at: Date.now() };
  emit(session, { type: "exit", code, signal });
  killGroup(session, "SIGTERM");
}

function killGroup(session, signal) {
  const pid = session.child.pid;
  if (!pid) return;
  try {
    // The child leads its own process group (detached), so this reaches the
    // shell, `cat`, `script` and whatever runs on the PTY — never the server.
    process.kill(-pid, signal);
  } catch {
    /* already gone */
  }
}

/**
 * Start a session.
 * @param {{command: {file: string, args: string[], exitFd: boolean, cols: number, rows: number}, label: string, cwd: string, env: NodeJS.ProcessEnv, spawnImpl?: typeof spawn}} opts
 */
export function createSession({ command, label, cwd, env, spawnImpl = spawn }) {
  sweep();
  const live = [...registry.values()].filter((s) => !s.exited);
  if (live.length >= MAX_SESSIONS) {
    return { ok: false, error: `At most ${MAX_SESSIONS} terminals can be open. Close one first.` };
  }
  const child = spawnImpl(command.file, command.args, {
    cwd,
    env,
    detached: true,
    windowsHide: true,
    stdio: command.exitFd ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
  const session = {
    id: randomUUID(),
    label,
    cols: command.cols,
    rows: command.rows,
    child,
    chunks: [],
    size: 0,
    seq: 0,
    exited: null,
    listeners: new Set(),
    createdAt: Date.now(),
    lastActive: Date.now(),
  };
  registry.set(session.id, session);

  const out = new StringDecoder("utf8");
  const err = new StringDecoder("utf8");
  child.stdout?.on("data", (b) => pushOutput(session, out.write(b)));
  child.stderr?.on("data", (b) => pushOutput(session, err.write(b)));
  if (command.exitFd && child.stdio[3]) {
    let buf = "";
    child.stdio[3].on("data", (b) => {
      buf += b.toString();
      const line = buf.split("\n")[0].trim();
      if (buf.includes("\n")) finish(session, Number.isFinite(Number(line)) ? Number(line) : null, null);
    });
    child.stdio[3].on("error", () => {});
  }
  child.stdin?.on("error", () => {});
  child.on("error", (e) => {
    pushOutput(session, `\r\n[could not start the terminal: ${e.message}]\r\n`);
    finish(session, null, null);
  });
  // stdout/stderr can still deliver data after "exit": wait for "close" so the
  // last output reaches the SSE clients, with a short cap in case a process
  // left on the PTY keeps the pipes open.
  child.on("exit", (code, signal) => {
    const timer = setTimeout(() => finish(session, code, signal), EXIT_DRAIN_MS);
    timer.unref?.();
    child.once("close", () => {
      clearTimeout(timer);
      finish(session, code, signal);
    });
  });
  return { ok: true, session };
}

export function getSession(id) {
  return typeof id === "string" ? registry.get(id) ?? null : null;
}

export function listSessions() {
  sweep();
  return [...registry.values()].map(describe);
}

export function describe(session) {
  return {
    id: session.id,
    label: session.label,
    cols: session.cols,
    rows: session.rows,
    createdAt: session.createdAt,
    exited: session.exited ? { code: session.exited.code, signal: session.exited.signal } : null,
  };
}

/** Chunks after `since`, for a client that reattaches. */
export function replay(session, since = 0) {
  return session.chunks.filter((c) => c.seq > since);
}

export function subscribe(session, listener) {
  session.listeners.add(listener);
  session.lastActive = Date.now();
  return () => {
    session.listeners.delete(listener);
    session.lastActive = Date.now();
  };
}

export function writeInput(session, data) {
  if (session.exited || !session.child.stdin || session.child.stdin.destroyed) return false;
  session.lastActive = Date.now();
  session.child.stdin.write(data);
  return true;
}

export function closeSession(session) {
  killGroup(session, "SIGHUP");
  setTimeout(() => killGroup(session, "SIGKILL"), 2000).unref?.();
  registry.delete(session.id);
  emit(session, { type: "closed" });
}

/** Drop sessions nobody has looked at for a while, and long-finished ones. */
export function sweep(now = Date.now()) {
  for (const s of registry.values()) {
    if (s.exited && now - s.exited.at > EXITED_KEEP_MS) registry.delete(s.id);
    else if (!s.exited && s.listeners.size === 0 && now - s.lastActive > IDLE_MS) closeSession(s);
  }
}

if (!globalThis.__careerOpsTerminalHooks) {
  globalThis.__careerOpsTerminalHooks = true;
  // Never leave a shell running after the dashboard stops.
  process.once("exit", () => {
    for (const s of registry.values()) killGroup(s, "SIGKILL");
  });
  setInterval(() => sweep(), 60 * 1000).unref();
}
