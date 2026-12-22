import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { pipelineInboxPath } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { setInboxSkip } from "@/lib/inbox-skip.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Inbox Skip/undo: flip `- [ ]` ↔ `- [x]` on the matching data/pipeline.md row.
// This is NOT /api/status — Home DecisionCard Skip writes a tracker Discarded
// status; the inbox is the pipeline checklist.

const ERROR_HTTP: Record<string, number> = {
  "invalid-url": 400,
  "unmatched": 404,
  "not-found": 404,
  "busy": 409,
  "stale": 409,
  "unsynced": 500,
};

const ERROR_MSG: Record<string, string> = {
  "invalid-url": "url must be an http(s) posting URL",
  "unmatched": "no pipeline row for that URL",
  "not-found": "pipeline.md not found",
  "busy": "The pipeline is being written right now (CLI or another tab). Try again.",
  "stale": "The pipeline changed since that Skip: reopen the row from the Inbox.",
  "unsynced": "The row changed but the pipeline file could not be synced to disk. Check it before trying again.",
};

export async function POST(req: Request) {
  const body = await readJsonObject<{ url?: unknown; done?: unknown; row?: unknown; at?: unknown; of?: unknown }>(req);
  if (!body) return NextResponse.json({ error: "bad json" }, { status: 400 });

  const url = typeof body.url === "string" ? body.url : "";
  if (body.done !== undefined && typeof body.done !== "boolean") {
    return NextResponse.json({ error: "done must be a boolean" }, { status: 400 });
  }
  const done = body.done !== false;
  // The row an Explore Skip closed, by the line it wrote in pipeline.md: the
  // undo flips that row only, so a same-URL row that was already checked stays
  // so — and a row that moved (another row removed above it) is still found.
  // Only a non-empty string is required: a valid posting URL runs to 2048
  // characters and the line adds its checkbox and cells, so a tighter cap
  // would reject the handle Skip itself just returned. The request body is
  // already bounded by readJsonObject.
  if (body.row !== undefined && (typeof body.row !== "string" || body.row === "")) {
    return NextResponse.json({ error: "row must be the pipeline line text" }, { status: 400 });
  }
  const row = body.row as string | undefined;
  // Which of identical rows the handle names (0-based): two copies of one URL
  // row differ only by this ordinal.
  if (body.at !== undefined && !(Number.isInteger(body.at) && (body.at as number) >= 0)) {
    return NextResponse.json({ error: "at must be the row's ordinal" }, { status: 400 });
  }
  const at = body.at as number | undefined;
  // How many identical rows carried that line when the Skip wrote the handle.
  // The undo refuses a handle whose count has changed (`stale`) rather than
  // flipping a row the ordinal no longer points at.
  if (body.of !== undefined && !(Number.isInteger(body.of) && (body.of as number) >= 1)) {
    return NextResponse.json({ error: "of must be the row's identical-row count" }, { status: 400 });
  }
  const of = body.of as number | undefined;

  // The same file the core writers use (CAREER_OPS_PIPELINE when set), so an
  // undo reaches the row a Skip closed.
  const file = pipelineInboxPath();
  const lockModule = path.join(resolveCodeRoot(process.cwd(), process.env), "pipeline-lock.mjs");
  if (!fs.existsSync(lockModule)) {
    return NextResponse.json(
      { error: "inbox skip needs the career-ops scripts; this root has data only", code: "core-script-missing" },
      { status: 503 },
    );
  }

  try {
    const result = await setInboxSkip(file, url, done, { lockModule, row, at, of });
    if (!result.ok) {
      const code = result.error;
      return NextResponse.json(
        { error: ERROR_MSG[code] ?? "skip failed", code },
        {
          status: ERROR_HTTP[code] ?? 400,
          ...(code === "busy" ? { headers: { "Retry-After": "5" } } : {}),
        },
      );
    }
    // The rename landed but the directory could not be synced: the row did
    // change in the file. Answer with the error instead of ok — a retry then
    // finds the row already in that state (matched, changed 0), which is true.
    if (result.durabilityError) {
      return NextResponse.json({ error: ERROR_MSG.unsynced, code: "unsynced" }, { status: ERROR_HTTP.unsynced });
    }
    return NextResponse.json({ ok: true, done, matched: result.matched, changed: result.changed });
  } catch {
    return NextResponse.json({ error: "write failed" }, { status: 500 });
  }
}
