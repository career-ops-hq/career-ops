import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { localDay } from "@/lib/home/awaiting.mjs";
import { setInboxSkip } from "@/lib/inbox-skip.mjs";
import { readJsonObject } from "@/lib/json-body";
import { cleanSkipReason, loadSkipPicks, saveSkipReason } from "@/lib/skip-reasons.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Inbox Skip/undo: flip `- [ ]` ↔ `- [x]` on the matching data/pipeline.md row.
// This is NOT /api/status — Home DecisionCard Skip writes a tracker Discarded
// status; the inbox is the pipeline checklist.
//
// A skip can carry the user's `reason`. It goes to data/learning/skip-reasons.jsonl
// after the row is ticked, and an undo removes it. A failure there never fails the
// skip: the row did change, so the answer says `reasonFailed` instead.

const ERROR_HTTP: Record<string, number> = {
  "invalid-url": 400,
  "unmatched": 404,
  "not-found": 404,
  "busy": 409,
};

const ERROR_MSG: Record<string, string> = {
  "invalid-url": "url must be an http(s) posting URL",
  "unmatched": "no pipeline row for that URL",
  "not-found": "pipeline.md not found",
  "busy": "The pipeline is being written right now (CLI or another tab). Try again.",
};

// A skip writes two files, one after the other. Without an order, an undo from another
// tab could finish between the two, and the older skip would then save its reason.
const running = new Map<string, Promise<unknown>>();
async function inOrder<T>(url: string, run: () => Promise<T>): Promise<T> {
  // Both spellings the core accepts for a URL wait in the same line.
  const key = url.trim().replaceAll("\\", "");
  const mine = (running.get(key) ?? Promise.resolve()).then(run);
  const settled = mine.catch(() => {});
  running.set(key, settled);
  try {
    return await mine;
  } finally {
    if (running.get(key) === settled) running.delete(key);
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{ url?: unknown; done?: unknown; reason?: unknown }>(req);
  if (!body) return NextResponse.json({ error: "bad json" }, { status: 400 });

  const url = typeof body.url === "string" ? body.url : "";
  if (body.done !== undefined && typeof body.done !== "boolean") {
    return NextResponse.json({ error: "done must be a boolean" }, { status: 400 });
  }
  const done = body.done !== false;

  const root = careerOpsRoot();
  const file = path.join(root, "data", "pipeline.md");
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  const lockModule = path.join(codeRoot, "pipeline-lock.mjs");
  if (!fs.existsSync(lockModule)) {
    return NextResponse.json(
      { error: "inbox skip needs the career-ops scripts; this root has data only", code: "core-script-missing" },
      { status: 503 },
    );
  }

  try {
    return await inOrder(url, async () => {
      const result = await setInboxSkip(file, url, done, { lockModule });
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
      const asked = done && body.reason != null;
      const reason = asked ? cleanSkipReason(body.reason, loadSkipPicks(codeRoot)) : null;
      let reasonFailed = asked && !reason;
      // A repeated skip without a reason changes no row, so it leaves the stored reason alone.
      if (reason || !done || result.changed > 0) {
        try {
          await saveSkipReason(root, result.target, reason, {
            today: localDay(),
            write: (target, text) => atomicWrite(resolveUserFileWriteTarget(target), text),
          });
        } catch (error) {
          console.error("[inbox/skip] skip reason not updated:", error);
          reasonFailed = true;
        }
      }
      return NextResponse.json({ ok: true, done, matched: result.matched, changed: result.changed, ...(reasonFailed ? { reasonFailed } : {}) });
    });
  } catch {
    return NextResponse.json({ error: "write failed" }, { status: 500 });
  }
}
