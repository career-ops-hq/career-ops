import os from "node:os";
import { NextResponse } from "next/server";
import { readJsonObject } from "@/lib/json-body";
import { KNOWN, findBin } from "@/lib/clis";
import { FREE_TERMINAL_OFF_REASON, buildPtyCommand, isFreePreset, resolvePreset } from "@/lib/terminal/pty-command.mjs";
import { createSession, describe, listSessions } from "@/lib/terminal/sessions.mjs";
import { availability, freeEnabled, terminalCwd, terminalEnv } from "@/lib/terminal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The CLI tab's terminal. Every request already passed src/proxy.ts's
// same-origin + loopback guard; on top of that the terminal refuses to exist on
// a server opened to the network (see terminalAvailability). The shell, Open and
// any Log in that would open a CLI's own session are opt-in on top of that
// (CAREER_OPS_WEB_TERMINAL=1).

export async function GET() {
  const avail = availability();
  return NextResponse.json({
    available: avail.ok,
    free: avail.ok && freeEnabled(),
    reason: avail.ok ? null : avail.reason,
    cwd: avail.ok ? terminalCwd() : null,
    sessions: avail.ok ? listSessions() : [],
  });
}

export async function POST(req: Request) {
  const avail = availability();
  if (!avail.ok) return NextResponse.json({ error: avail.reason }, { status: 403 });

  const body = await readJsonObject<{ preset?: unknown; cliId?: unknown; cols?: unknown; rows?: unknown }>(req);
  if (!body) return NextResponse.json({ error: "bad json" }, { status: 400 });

  const preset = typeof body.preset === "string" ? body.preset : "";
  if (isFreePreset(preset) && !freeEnabled()) return NextResponse.json({ error: FREE_TERMINAL_OFF_REASON }, { status: 403 });
  const cliId = typeof body.cliId === "string" ? body.cliId : undefined;
  const spec = cliId ? KNOWN.find((c) => c.id === cliId) : undefined;
  if (cliId && !spec) return NextResponse.json({ error: `Unknown CLI: ${cliId}` }, { status: 400 });

  const resolved = resolvePreset({
    preset,
    cliId,
    cliBin: spec ? findBin(spec.bin) : null,
    shell: process.env.SHELL || (os.userInfo().shell ?? undefined),
  });
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 400 });
  // Read off the resolved command, not the preset name: Log in on a CLI with no
  // login subcommand starts that CLI's own session, the same as Open.
  if (resolved.free && !freeEnabled()) return NextResponse.json({ error: FREE_TERMINAL_OFF_REASON }, { status: 403 });

  const command = buildPtyCommand({ platform: process.platform, argv: resolved.argv, cols: body.cols, rows: body.rows });
  if (!command) return NextResponse.json({ error: "No terminal on this platform." }, { status: 400 });

  const created = createSession({ command, label: resolved.label, cwd: terminalCwd(), env: terminalEnv() });
  if (!created.ok) return NextResponse.json({ error: created.error }, { status: 409 });
  return NextResponse.json(describe(created.session), { status: 201 });
}
