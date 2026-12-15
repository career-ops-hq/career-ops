"use client";

import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { CheckCircle2, CircleAlert, CircleHelp, Loader2, LogIn, Plus, RefreshCw, TerminalSquare, X } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type CliAuth = {
  id: string;
  name: string;
  installed: boolean;
  path: string | null;
  loggedIn: boolean | null;
  detail: string | null;
  canCheckStatus: boolean;
};

type SessionInfo = {
  id: string;
  label: string;
  cols: number;
  rows: number;
  createdAt: number;
  exited: { code: number | null; signal: string | null } | null;
};

type TerminalState = { available: boolean; free: boolean; reason: string | null; cwd: string | null; sessions: SessionInfo[] };

const THEME = {
  background: "#0a0a0a",
  foreground: "#fafafa",
  cursor: "#e07a2e",
  selectionBackground: "#e07a2e55",
};

export function CliConsole() {
  const [clis, setClis] = useState<CliAuth[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [termReady, setTermReady] = useState(false);
  const [state, setState] = useState<TerminalState | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const activeRef = useRef<string | null>(null);
  activeRef.current = active;

  const refreshAuth = useCallback(async () => {
    setChecking(true);
    try {
      const r = await fetch("/api/clis/auth");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = (await r.json()) as { clis: CliAuth[] };
      setClis(j.clis);
      setAuthError(null);
    } catch {
      // Keep the last good list: a failed check says nothing about what is installed.
      setAuthError("Could not check the installed CLIs. Try again.");
    } finally {
      setChecking(false);
    }
  }, []);

  const refreshSessions = useCallback(async () => {
    const r = await fetch("/api/terminal");
    const j = (await r.json()) as TerminalState;
    setState(j);
    return j;
  }, []);

  useEffect(() => {
    void refreshAuth();
    void refreshSessions().then((j) => {
      const live = j.sessions.filter((s) => !s.exited);
      if (live.length) setActive(live[live.length - 1].id);
    });
  }, [refreshAuth, refreshSessions]);

  // One xterm instance for the panel; switching sessions resets and replays.
  useEffect(() => {
    if (!state?.available || !hostRef.current || termRef.current) return;
    let disposed = false;
    let onResize: (() => void) | null = null;
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (disposed || !hostRef.current) return;
      const term = new Terminal({
        cursorBlink: true,
        fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace',
        fontSize: 13,
        theme: THEME,
        scrollback: 5000,
        convertEol: false,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(hostRef.current);
      fit.fit();
      termRef.current = term;
      fitRef.current = fit;
      setTermReady(true); // re-run the attach effect for a session restored before xterm loaded
      term.writeln("\x1b[2mNo terminal open. Start one with “New shell” or a Log in button above.\x1b[0m");
      // Input goes out in order: each POST waits for the previous one.
      let queue = Promise.resolve();
      term.onData((data) => {
        const id = activeRef.current;
        if (!id) return;
        queue = queue.then(() =>
          fetch(`/api/terminal/${id}/input`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ data }),
          }).then(() => undefined, () => undefined),
        );
      });
      onResize = () => {
        // The PTY keeps the size it started with, so only refit when idle.
        if (!activeRef.current) fit.fit();
      };
      window.addEventListener("resize", onResize);
    })();
    return () => {
      disposed = true;
      if (onResize) window.removeEventListener("resize", onResize);
    };
  }, [state?.available]);

  useEffect(
    () => () => {
      termRef.current?.dispose();
      termRef.current = null;
      setTermReady(false);
    },
    [],
  );

  // Attach the panel to the active session's output stream.
  useEffect(() => {
    const term = termRef.current;
    if (!active || !term) return;
    const info = state?.sessions.find((s) => s.id === active);
    term.reset();
    if (info) term.resize(info.cols, info.rows);
    let lastSeq = 0;
    const es = new EventSource(`/api/terminal/${active}?since=0`);
    es.addEventListener("output", (e) => {
      const { seq, data } = JSON.parse((e as MessageEvent).data) as { seq: number; data: string };
      if (seq <= lastSeq) return; // EventSource reconnects replay from 0
      lastSeq = seq;
      term.write(data);
    });
    const ended = (msg: string) => {
      es.close();
      term.write(`\r\n\x1b[2m${msg}\x1b[0m\r\n`);
      void refreshSessions();
      void refreshAuth();
    };
    es.addEventListener("exit", (e) => {
      const { code, signal } = JSON.parse((e as MessageEvent).data) as { code: number | null; signal: string | null };
      ended(`[process ended${code !== null ? ` with code ${code}` : signal ? ` (${signal})` : ""}]`);
    });
    es.addEventListener("closed", () => ended("[terminal closed]"));
    term.focus();
    return () => es.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, termReady]);

  async function start(preset: string, cliId?: string) {
    setError(null);
    setStarting(true);
    try {
      const dims = fitRef.current?.proposeDimensions();
      const r = await fetch("/api/terminal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset, cliId, cols: dims?.cols ?? 100, rows: dims?.rows ?? 30 }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? "Could not start the terminal.");
        return;
      }
      await refreshSessions();
      setActive(j.id);
    } finally {
      setStarting(false);
    }
  }

  async function close(id: string) {
    await fetch(`/api/terminal/${id}`, { method: "DELETE" });
    const j = await refreshSessions();
    if (active === id) {
      const live = j.sessions.filter((s) => !s.exited);
      setActive(live.length ? live[live.length - 1].id : null);
      if (!live.length) {
        termRef.current?.reset();
        fitRef.current?.fit();
      }
    }
  }

  const installed = clis?.filter((c) => c.installed) ?? [];
  const missing = clis?.filter((c) => !c.installed) ?? [];
  const loggedOut = installed.filter((c) => c.loggedIn === false);

  return (
    <div className="space-y-6">
      {loggedOut.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <CircleAlert className="size-4 text-amber-800 dark:text-amber-400" />
          <span className="flex-1">
            {loggedOut.map((c) => c.name).join(", ")} {loggedOut.length > 1 ? "are" : "is"} not logged in, so evaluations and
            CV runs will fail.
          </span>
          <Button size="sm" onClick={() => start("login", loggedOut[0].id)} disabled={starting || !state?.available}>
            <LogIn className="size-3.5" /> Log in to {loggedOut[0].name}
          </Button>
        </div>
      )}

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">AI CLIs on this computer</h2>
          <Button variant="ghost" size="sm" onClick={() => refreshAuth()} disabled={checking}>
            <RefreshCw className={cn("size-3.5", checking && "animate-spin")} /> Check again
          </Button>
        </div>
        {authError && (
          <div role="alert" className="mb-3 text-sm text-red-500">
            {authError}
          </div>
        )}
        {clis === null && !authError ? (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Checking installed CLIs…
          </div>
        ) : clis === null ? null : installed.length === 0 ? (
          <Card className="text-sm text-muted">No supported AI CLI found. Install Claude Code from claude.ai/code, then check again.</Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {installed.map((c) => (
              <Card key={c.id} className="flex flex-col gap-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium">{c.name}</div>
                    <div className="truncate font-mono text-xs text-faint" title={c.path ?? ""}>
                      {c.path}
                    </div>
                  </div>
                  <AuthBadge cli={c} />
                </div>
                {c.detail && <div className="truncate text-xs text-muted">{c.detail}</div>}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant={c.loggedIn === false ? "primary" : "outline"} onClick={() => start("login", c.id)} disabled={starting || !state?.available}>
                    <LogIn className="size-3.5" /> Log in
                  </Button>
                  {c.canCheckStatus && (
                    <Button size="sm" variant="outline" onClick={() => start("status", c.id)} disabled={starting || !state?.available}>
                      Status
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => start("open", c.id)} disabled={starting || !state?.free} title={state?.available && !state.free ? "Off by default. Set CAREER_OPS_WEB_TERMINAL=1 to turn it on." : undefined}>
                    Open {c.id}
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )}
        {missing.length > 0 && (
          <p className="mt-2 text-xs text-faint">Not installed: {missing.map((c) => c.name).join(", ")}.</p>
        )}
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Terminal</h2>
          {state?.available && (
            <Button size="sm" variant="secondary" onClick={() => start("shell")} disabled={starting || !state.free} title={!state.free ? "Off by default. Set CAREER_OPS_WEB_TERMINAL=1 to turn it on." : undefined}>
              {starting ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />} New shell
            </Button>
          )}
        </div>

        {error && <div className="mb-3 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-400">{error}</div>}

        {state && !state.available ? (
          <Card className="text-sm text-muted">{state.reason}</Card>
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-[#0a0a0a]">
            <div className="flex items-center gap-1 overflow-x-auto border-b border-white/10 px-2 py-1.5">
              {state?.sessions.length ? (
                state.sessions.map((s) => (
                  <div
                    key={s.id}
                    className={cn(
                      "flex shrink-0 items-center gap-1 rounded-md pl-2.5 pr-1 text-xs",
                      s.id === active ? "bg-white/10 text-white" : "text-zinc-400 hover:bg-white/5",
                    )}
                  >
                    <button type="button" className="flex items-center gap-1.5 py-1" onClick={() => setActive(s.id)}>
                      <TerminalSquare className="size-3.5" />
                      {s.label}
                      {s.exited && <span className="text-zinc-500">· ended</span>}
                    </button>
                    <button type="button" aria-label={`Close ${s.label}`} className="rounded p-1 hover:bg-white/10" onClick={() => close(s.id)}>
                      <X className="size-3" />
                    </button>
                  </div>
                ))
              ) : (
                <span className="px-1 py-1 text-xs text-zinc-500">{state?.cwd ? `Starts in ${state.cwd}` : "Loading…"}</span>
              )}
            </div>
            <div ref={hostRef} className="h-[460px] p-2" />
          </div>
        )}
        <p className="mt-2 text-xs text-faint">
          Runs on this computer with your user permissions, like Terminal.app. Only available while the dashboard is reachable from
          this computer alone. Log in and Status always work; the shell and Open need CAREER_OPS_WEB_TERMINAL=1. Tip: to log in,
          press Log in, open the link it prints, then paste the code back here.
        </p>
      </section>
    </div>
  );
}

function AuthBadge({ cli }: { cli: CliAuth }) {
  if (cli.loggedIn === true)
    return (
      <Badge tone="good" className="flex shrink-0 items-center gap-1">
        <CheckCircle2 className="size-3" /> Logged in
      </Badge>
    );
  if (cli.loggedIn === false)
    return (
      <Badge tone="warn" className="flex shrink-0 items-center gap-1">
        <CircleAlert className="size-3" /> Not logged in
      </Badge>
    );
  return (
    <Badge tone="muted" className="flex shrink-0 items-center gap-1" title="This CLI cannot report its login state; use Log in if runs fail.">
      <CircleHelp className="size-3" /> Unknown
    </Badge>
  );
}
