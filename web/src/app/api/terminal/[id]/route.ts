import { NextResponse } from "next/server";
import { closeSession, getSession, replay, subscribe } from "@/lib/terminal/sessions.mjs";
import { availability } from "@/lib/terminal/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

// Server-sent events: what the session printed after `?since=<seq>`, then live
// output, then an `exit` event. Reconnecting with the last seen seq resumes
// without duplicates.
export async function GET(req: Request, { params }: RouteContext) {
  if (!availability().ok) return NextResponse.json({ error: "terminal unavailable" }, { status: 403 });
  const { id } = await params;
  const session = getSession(id);
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const since = Number(new URL(req.url).searchParams.get("since") ?? 0) || 0;

  const enc = new TextEncoder();
  let unsubscribe: () => void = () => {};
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          /* closed */
        }
      };
      const end = () => {
        unsubscribe();
        if (heartbeat) clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      for (const chunk of replay(session, since)) send("output", chunk);
      if (session.exited) {
        send("exit", { code: session.exited.code, signal: session.exited.signal });
        end();
        return;
      }
      unsubscribe = subscribe(session, (ev: { type: string; seq?: number; data?: string; code?: number | null; signal?: string | null }) => {
        if (ev.type === "output") send("output", { seq: ev.seq, data: ev.data });
        else if (ev.type === "exit") {
          send("exit", { code: ev.code, signal: ev.signal });
          end();
        } else if (ev.type === "closed") {
          send("closed", {});
          end();
        }
      });
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(enc.encode(`: ping\n\n`));
        } catch {
          end();
        }
      }, 15000);
      req.signal.addEventListener("abort", end);
    },
    cancel() {
      unsubscribe();
      if (heartbeat) clearInterval(heartbeat);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function DELETE(_req: Request, { params }: RouteContext) {
  const { id } = await params;
  const session = getSession(id);
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
  closeSession(session);
  return NextResponse.json({ ok: true });
}
