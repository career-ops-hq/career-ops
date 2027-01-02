import fs from "node:fs";
import path from "node:path";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { CHANNELS, isRealISODate, localISODate } from "@/lib/followups";
import { parseFollowupId } from "@/lib/followup-id.mjs";
import { followupsLogPath, withFollowupsWrite, followupsWriteError } from "@/lib/followups-server";
import { readJsonObject } from "@/lib/json-body";
import { findFollowupLine, isDisplayedFollowup } from "@/lib/displayed-followup.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Append-only follow-up log → data/follow-ups.md (NEVER clobber; the cadence
// calculator reads this to advance the schedule). Writes the canonical TABLE row
// the core's followup-cadence.mjs parses:
//   | num | appNum | date | company | role | channel | contact | notes |
// (Earlier builds wrote bullet lines; those stay in place — the core parser now
// reads both formats — but every new log is a full-fidelity table row.)

/** Table cells must stay single-line and pipe-free. `max` optional — notes are
 *  deliberately uncapped (user decision), identity fields keep a sanity cap. */
function cell(v: unknown, max?: number): string {
  const s = String(v ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "/")
    .trim();
  return max ? s.slice(0, max) : s;
}

const TABLE_HEADER = "| num | appNum | date | company | role | channel | contact | notes |\n|---|---|---|---|---|---|---|---|\n";

/** After a failed append: cut the log back to `before`, how it was read. Only while
 *  it is exactly `before` plus `piece`, the bytes this save wrote. Otherwise someone
 *  else changed the log, and cutting could take that with it. The check and the cut
 *  use one open file, so a log that is replaced in between is never cut. */
function takeBack(file: string, before: Buffer, piece: Buffer): boolean {
  try {
    const fd = fs.openSync(file, "r+");
    try {
      if (!fs.readFileSync(fd).equals(Buffer.concat([before, piece]))) return false;
      fs.ftruncateSync(fd, before.length);
      return true;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Add `text` to the end of the log, and take back what was written when that
 *  fails: a full disk would leave half a row, and logging again would add a second
 *  one. Without a count (written is 0) nothing is cut. Never by replacing the
 *  file. modes/followup.md has the assistant add rows by hand without the lock,
 *  and a replacement would drop one written since the log was read. */
function appendWhole(file: string, before: Buffer, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  // writeSync says how much it wrote; appendFileSync does not.
  let written = 0;
  try {
    const fd = fs.openSync(file, "a");
    try {
      while (written < bytes.length) written += fs.writeSync(fd, bytes, written);
    } finally {
      fs.closeSync(fd);
    }
  } catch (cause) {
    if (written === 0 || takeBack(file, before, bytes.subarray(0, written))) throw cause;
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Check the end of the follow-up log before you try again. Saving failed (${reason}), and part of this row may be in it.`, { cause });
  }
}

export async function POST(req: Request) {
  const body = await readJsonObject<{
    appNum?: string | number;
    num?: string | number; // legacy alias for appNum (old home-card payload)
    company?: string;
    role?: string;
    date?: string;
    channel?: string;
    contact?: string;
    notes?: string;
    note?: string; // legacy alias for notes
  }>(req);
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });

  const appNum = parseFollowupId(body.appNum ?? body.num);
  if (appNum === null) {
    return Response.json({ error: "appNum (application #) required" }, { status: 400 });
  }
  const company = cell(body.company, 80);
  if (!company) return Response.json({ error: "company required" }, { status: 400 });

  // Default to the LOCAL day (local-first app — server clock is the user's
  // clock); validate as a REAL calendar date, not just the shape: one
  // impossible date (2026-13-45) in the log would crash the cadence engine.
  // FIX #7782: type-check before .trim(): a non-string (number, boolean, object,
  // array) would otherwise throw a TypeError and surface as a 500.
  if (body.date != null && typeof body.date !== "string") {
    return Response.json({ error: "date must be a string" }, { status: 400 });
  }
  const date = (body.date ?? localISODate()).trim();
  if (!isRealISODate(date)) {
    return Response.json({ error: "date must be a real calendar date (YYYY-MM-DD)" }, { status: 400 });
  }
  // FIX #7782: same guard for channel.
  if (body.channel != null && typeof body.channel !== "string") {
    return Response.json({ error: "channel must be a string" }, { status: 400 });
  }
  const rawChannel = (body.channel ?? "Other").trim();
  const channel = CHANNELS.find((c) => c.toLowerCase() === rawChannel.toLowerCase());
  if (!channel) {
    return Response.json({ error: `channel must be one of: ${CHANNELS.join(", ")}` }, { status: 400 });
  }
  const role = cell(body.role, 80);
  const contact = cell(body.contact, 120);
  const notes = cell(body.notes ?? body.note ?? "");

  const file = followupsLogPath();
  try {
    return await withFollowupsWrite(file, () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let current = Buffer.alloc(0);
      try {
        current = fs.readFileSync(file);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      const existing = current.toString("utf8");

      // Auto-increment num = max existing TABLE num + 1 (legacy bullets carry none).
      let maxNum = 0;
      let hasHeader = false;
      for (const line of existing.split("\n")) {
        if (!line.startsWith("|")) continue;
        const first = line.split("|")[1]?.trim() ?? "";
        // Both header spellings exist in the wild: "num" (this writer) and
        // "#" (files created per modes/followup.md) — recognize either, or a
        // second header block gets appended into CLI-created files.
        if (/^(num|#)$/i.test(first)) hasHeader = true;
        const n = Number.parseInt(first, 10);
        if (Number.isInteger(n) && n > maxNum) maxNum = n;
      }
      const num = maxNum + 1;

      // An empty log is a new one: a failed first save leaves it that way.
      let out = existing ? "" : "# Follow-ups\n\n";
      // CLI-created files may lack a trailing newline — guard regardless of
      // whether we're also inserting the header, or the row glues to the last line.
      if (existing && !existing.endsWith("\n")) out += "\n";
      if (!hasHeader) out += TABLE_HEADER;
      out += `| ${num} | ${appNum} | ${date} | ${company} | ${role} | ${channel} | ${contact} | ${notes} |\n`;
      appendWhole(file, current, out);
      return Response.json({ ok: true, num, appNum, date, channel });
    });
  } catch (e) {
    return followupsWriteError(e, "write failed");
  }
}

// Remove ONE logged follow-up by its `num` (mistake correction — user-initiated
// from the history panel). Only the matching table row is dropped; every other
// byte of the file (header, other rows, legacy bullets) is preserved. Legacy
// bullets carry no num and cannot be deleted here.
export async function DELETE(req: Request) {
  const body = await readJsonObject<{ num?: string | number; expectFollowup?: unknown }>(req);
  if (!body) return Response.json({ error: "bad json" }, { status: 400 });
  const num = parseFollowupId(body.num);
  if (num === null) return Response.json({ error: "num required" }, { status: 400 });
  // The follow-up the page DISPLAYS. Optional, so an existing caller keeps
  // working, but an unusable value is a 400 rather than a silently dropped guard.
  const shown = body.expectFollowup;
  if (shown !== undefined && !isDisplayedFollowup(shown)) {
    return Response.json({ error: "expectFollowup must be the displayed follow-up" }, { status: 400 });
  }

  const file = followupsLogPath();
  if (!fs.existsSync(file)) return Response.json({ error: "no follow-up log" }, { status: 404 });
  try {
    return await withFollowupsWrite(file, () => {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      const idx = findFollowupLine(lines, num, shown);
      if (idx === "moved") {
        return Response.json({ error: "this entry changed since the page loaded. Check the history and choose again.", code: "row-changed" }, { status: 409 });
      }
      if (idx === "gone") return Response.json({ error: `follow-up #${num} not found` }, { status: 404 });
      lines.splice(idx, 1);
      // Follow a linked data/follow-ups.md so the delete updates the shared
      // file instead of replacing the link with a regular copy.
      atomicWrite(resolveUserFileWriteTarget(file), lines.join("\n"));
      return Response.json({ ok: true, num });
    });
  } catch (e) {
    return followupsWriteError(e, "delete failed");
  }
}