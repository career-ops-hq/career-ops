import { NextResponse } from "next/server";
import { readJsonObject } from "@/lib/json-body";
import { getSession, writeInput } from "@/lib/terminal/sessions.mjs";
import { availability } from "@/lib/terminal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_INPUT = 64 * 1024;

type RouteContext = { params: Promise<{ id: string }> };

// Keystrokes (and pastes) from the page, written to the session's PTY as is.
export async function POST(req: Request, { params }: RouteContext) {
  if (!availability().ok) return NextResponse.json({ error: "terminal unavailable" }, { status: 403 });
  const { id } = await params;
  const session = getSession(id);
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await readJsonObject<{ data?: unknown }>(req);
  if (!body || typeof body.data !== "string") return NextResponse.json({ error: "data required" }, { status: 400 });
  if (body.data.length > MAX_INPUT) return NextResponse.json({ error: "input too large" }, { status: 413 });
  if (!writeInput(session, body.data)) return NextResponse.json({ error: "session has ended" }, { status: 410 });
  return NextResponse.json({ ok: true });
}
