import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, findApplication, readReport } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { localDay } from "@/lib/home/awaiting.mjs";
import { readJsonObject } from "@/lib/json-body";
import { MAX_NOTE_LENGTH, cvMatchRequirements, formatNote, matchRevision, noteFileName, notesDir, readNoteText } from "@/lib/match-notes.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Save one "What I did" note, or delete it when the text is empty. It writes
// only documents/notes/: cv.md and the profile change through the intake mode,
// after the user confirms. The report, company and match come from disk, not
// from the request. `revision` is what the page showed: after a re-score the row has
// another report, and a note written for the old one must not land there.
export async function POST(req: Request) {
  const body = await readJsonObject<{ id?: unknown; requirement?: unknown; revision?: unknown; text?: unknown; before?: unknown }>(req);
  if (!body) return NextResponse.json({ error: "bad json" }, { status: 400 });
  const { id, requirement, revision, text, before } = body;
  if (typeof id !== "string" || typeof requirement !== "string" || typeof revision !== "string" || typeof text !== "string" || typeof before !== "string") {
    return NextResponse.json({ error: "id, requirement, revision, text and before must be strings" }, { status: 400 });
  }
  const note = text.replace(/\r\n?/g, "\n").trim();
  if (note.length > MAX_NOTE_LENGTH) return NextResponse.json({ error: `A note can be up to ${MAX_NOTE_LENGTH} characters.` }, { status: 413 });

  try {
    const report = readReport(id);
    if (!report) return NextResponse.json({ error: "no report for that id" }, { status: 404 });
    const rows = cvMatchRequirements(report.content);
    const row = rows.find((r) => r.requirement === requirement);
    if (revision !== matchRevision(report.file, rows) || (requirement && !row)) {
      return NextResponse.json({ error: "This report changed. Copy your text, then reload the page." }, { status: 409 });
    }
    const file = path.join(/* turbopackIgnore: true */ notesDir(careerOpsRoot()), noteFileName(report.file, requirement));
    const saved = readNoteText(file);
    if (saved === note) return NextResponse.json({ ok: true, text: note });
    if (saved !== before.trim()) {
      return NextResponse.json({ error: "This note changed somewhere else. Copy your text, then reload the page." }, { status: 409 });
    }
    if (note) {
      const app = findApplication(id);
      atomicWrite(resolveUserFileWriteTarget(file), formatNote({
        report: report.file,
        company: app?.company ?? "",
        role: app?.role ?? "",
        requirement,
        match: row?.match ?? "",
        date: localDay(),
      }, note));
    } else {
      fs.rmSync(file);
    }
    return NextResponse.json({ ok: true, text: note });
  } catch (error) {
    console.error("[match-notes] not saved:", error);
    return NextResponse.json({ error: "The note was not saved. Please try again." }, { status: 500 });
  }
}
