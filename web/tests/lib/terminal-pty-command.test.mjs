// The CLI tab's terminal: availability gate, preset resolution, PTY wrapping,
// and (on macOS/Linux) a real round trip through the session registry.
//
// Run:  node --test tests/lib/terminal-pty-command.test.mjs

import { test } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { HOST_FLAG_ENV, buildPtyCommand, freeTerminalEnabled, isFreePreset, resolvePreset, shellQuote, terminalAvailability } from "../../src/lib/terminal/pty-command.mjs";
import { HOST_FLAG_ENV as LAUNCHER_HOST_FLAG_ENV } from "../../src/lib/bind-host.mjs";
import { closeSession, createSession, replay, subscribe, writeInput } from "../../src/lib/terminal/sessions.mjs";

test("terminal is available on loopback macOS and Linux", () => {
  assert.deepEqual(terminalAvailability({ platform: "darwin", env: {} }), { ok: true });
  assert.deepEqual(terminalAvailability({ platform: "linux", env: { CAREER_OPS_WEB_ALLOWED_HOSTS: "localhost, 127.0.0.1" } }), { ok: true });
});

test("terminal refuses when the server is opened to a non-loopback host", () => {
  const r = terminalAvailability({ platform: "darwin", env: { CAREER_OPS_WEB_ALLOWED_HOSTS: "192.168.1.20" } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /192\.168\.1\.20/);
});

test("terminal refuses when the run carried its own -H/--hostname", () => {
  // The launcher marks such a run: the flag moves the bind and the allow-list
  // stays empty, so nothing else here would notice a LAN-reachable server.
  const r = terminalAvailability({ platform: "darwin", env: { [HOST_FLAG_ENV]: "1" } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /-H\/--hostname/);
  // Any other value is not the launcher's mark.
  assert.deepEqual(terminalAvailability({ platform: "darwin", env: { [HOST_FLAG_ENV]: "0" } }), { ok: true });
  assert.deepEqual(terminalAvailability({ platform: "darwin", env: { [HOST_FLAG_ENV]: "" } }), { ok: true });
  // And it stays refused even when the allow-list is loopback only.
  assert.equal(terminalAvailability({ platform: "linux", env: { CAREER_OPS_WEB_ALLOWED_HOSTS: "localhost", [HOST_FLAG_ENV]: "1" } }).ok, false);
});

test("the launcher and the terminal gate spell the host-flag variable the same way", () => {
  assert.equal(HOST_FLAG_ENV, LAUNCHER_HOST_FLAG_ENV);
});

test("terminal is unsupported on Windows", () => {
  assert.equal(terminalAvailability({ platform: "win32", env: {} }).ok, false);
});

test("the shell and Open are opt-in; Log in and Status are not", () => {
  assert.equal(freeTerminalEnabled({}), false);
  assert.equal(freeTerminalEnabled({ CAREER_OPS_WEB_TERMINAL: "0" }), false);
  assert.equal(freeTerminalEnabled({ CAREER_OPS_WEB_TERMINAL: "true" }), false);
  assert.equal(freeTerminalEnabled({ CAREER_OPS_WEB_TERMINAL: " 1 " }), true);
  assert.equal(isFreePreset("shell"), true);
  assert.equal(isFreePreset("open"), true);
  for (const preset of ["login", "status", "logout"]) assert.equal(isFreePreset(preset), false);
});

test("presets map to fixed argv; unknown presets are refused", () => {
  assert.deepEqual(resolvePreset({ preset: "login", cliId: "claude", cliBin: "/x/claude" }).argv, ["/x/claude", "auth", "login"]);
  assert.deepEqual(resolvePreset({ preset: "status", cliId: "claude", cliBin: "/x/claude" }).argv, ["/x/claude", "auth", "status", "--text"]);
  assert.deepEqual(resolvePreset({ preset: "login", cliId: "codex", cliBin: "/x/codex" }).argv, ["/x/codex", "login"]);
  // No login subcommand: the CLI's own interactive session handles it.
  assert.deepEqual(resolvePreset({ preset: "login", cliId: "gemini", cliBin: "/x/gemini" }).argv, ["/x/gemini"]);
  assert.equal(resolvePreset({ preset: "status", cliId: "gemini", cliBin: "/x/gemini" }).ok, false);
  assert.equal(resolvePreset({ preset: "login", cliId: "claude", cliBin: null }).ok, false);
  assert.equal(resolvePreset({ preset: "rm -rf /" }).ok, false);
  assert.deepEqual(resolvePreset({ preset: "shell", shell: "/bin/bash" }).argv, ["/bin/bash", "-l"]);
  assert.deepEqual(resolvePreset({ preset: "shell", shell: "bash; evil" }).argv, ["/bin/zsh", "-l"]);
});

test("every result that starts an open-ended session is marked free, including the login fallback", () => {
  assert.equal(resolvePreset({ preset: "shell" }).free, true);
  assert.equal(resolvePreset({ preset: "open", cliId: "claude", cliBin: "/x/claude" }).free, true);
  // A CLI with no login subcommand: Log in runs its own interactive session, as Open does.
  const fallback = resolvePreset({ preset: "login", cliId: "gemini", cliBin: "/x/gemini" });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.free, true);
  // Fixed commands are not free.
  for (const [preset, cliId] of [["login", "claude"], ["status", "claude"], ["logout", "claude"], ["login", "codex"], ["status", "codex"]]) {
    assert.equal(resolvePreset({ preset, cliId, cliBin: `/x/${cliId}` }).free, false, `${cliId} ${preset}`);
  }
});

test("argv travels as positional parameters, never in the script text", () => {
  const evil = "$(touch /tmp/pwned)";
  const mac = buildPtyCommand({ platform: "darwin", argv: ["/bin/echo", evil], cols: 80, rows: 24 });
  assert.equal(mac.file, "/bin/sh");
  assert.ok(!mac.args[1].includes(evil));
  assert.equal(mac.args.at(-1), evil);
  assert.equal(mac.exitFd, true);
  const linux = buildPtyCommand({ platform: "linux", argv: ["/bin/echo", evil], cols: 80, rows: 24 });
  assert.ok(linux.args[4].includes(shellQuote(evil)));
  assert.equal(buildPtyCommand({ platform: "win32", argv: ["x"] }), null);
});

test("sizes are clamped to sane integers", () => {
  const c = buildPtyCommand({ platform: "darwin", argv: ["x"], cols: "9999", rows: -3 });
  assert.equal(c.cols, 500);
  assert.equal(c.rows, 5);
  const d = buildPtyCommand({ platform: "darwin", argv: ["x"], cols: "abc", rows: undefined });
  assert.equal(d.cols, 100);
  assert.equal(d.rows, 30);
});

test("shellQuote survives single quotes", () => {
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
});

const realPty = process.platform === "darwin" || process.platform === "linux";

test("a session runs on a real PTY, takes input and reports its exit code", { skip: !realPty, timeout: 10000 }, async () => {
  const command = buildPtyCommand({
    platform: process.platform,
    argv: ["/bin/sh", "-c", "stty size; printf 'name? '; read x; echo got:$x; exit 7"],
    cols: 90,
    rows: 33,
  });
  const created = createSession({ command, label: "test", cwd: process.cwd(), env: { ...process.env, TERM: "xterm-256color" } });
  assert.equal(created.ok, true);
  const session = created.session;
  const exit = await new Promise((resolve) => {
    let typed = false;
    subscribe(session, (ev) => {
      if (ev.type === "output" && !typed && /name\? /.test(replay(session).map((c) => c.data).join(""))) {
        typed = true;
        writeInput(session, "hello\r");
      }
      if (ev.type === "exit") resolve(ev);
    });
  });
  const out = replay(session).map((c) => c.data).join("");
  assert.match(out, /33 90/);
  assert.match(out, /got:hello/);
  assert.equal(exit.code, 7);
  closeSession(session);
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = Object.assign(new EventEmitter(), { destroyed: false });
  child.stdio = [child.stdin, child.stdout, child.stderr];
  child.pid = undefined; // nothing to signal
  return child;
}

test("output that arrives after the child exits is delivered before the exit event", () => {
  const child = fakeChild();
  const r = createSession({ command: { file: "x", args: [], cols: 80, rows: 24 }, label: "t", cwd: ".", env: {}, spawnImpl: () => child });
  assert.equal(r.ok, true);
  const seen = [];
  subscribe(r.session, (e) => seen.push(e.type === "output" ? `out:${e.data}` : e.type));
  child.emit("exit", 0, null);
  child.stdout.emit("data", Buffer.from("last words"));
  assert.equal(r.session.exited, null, "exit waits for the streams to drain");
  child.emit("close", 0, null);
  assert.deepEqual(seen, ["out:last words", "exit"]);
  assert.deepEqual(r.session.exited && { code: r.session.exited.code }, { code: 0 });
});
