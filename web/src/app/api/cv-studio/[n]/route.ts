import { NextResponse } from "next/server";
import { readJsonObject } from "@/lib/json-body";
import { editsRevision, keywordsInText, loadStudio, missingDataFolderMessage, recordPdfExport, renderEditedPdf, restoreIndexedFullPdf, saveEdits, storedEditsRevision } from "@/lib/cv-studio/server";
import { acquireTrackerWrite, releaseTrackerWrite } from "@/lib/core/run-registry";
import { parseEdits, type StudioEdits } from "@/lib/cv-studio/studio.mjs";
import { createPutOrder } from "@/lib/cv-studio/put-order.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ n: string }> };

const NOT_FOUND = { "no-report": 404, "no-tailored-cv": 404, "unreadable-layout": 422 } as const;

const saving = new Set<string>();
const putOrder = createPutOrder();

type SaveBody = { tab?: unknown; rev?: unknown; revision?: unknown };

function changedElsewhere(reportNum: string, sourceHash: string, body: SaveBody) {
  return putOrder.changedElsewhere(reportNum, body.tab, body.revision, storedEditsRevision(reportNum, sourceHash));
}

// Every check and the write, with no await in between, so another save cannot
// land in the middle. Returns the stored revision, or why nothing was written.
function store(reportNum: string, edits: StudioEdits, body: SaveBody): { revision: string } | { refused: "changed" | "superseded" } {
  if (changedElsewhere(reportNum, edits.sourceHash, body)) return { refused: "changed" };
  if (!putOrder.accept(reportNum, body.tab, body.rev)) return { refused: "superseded" };
  saveEdits(reportNum, edits);
  const revision = editsRevision(edits);
  putOrder.wrote(reportNum, body.tab, revision);
  return { revision };
}

function refusal(why: "changed" | "superseded") {
  return why === "changed" ? NextResponse.json({ error: "changed" }, { status: 409 }) : NextResponse.json({ ok: true, superseded: true });
}

export async function GET(_req: Request, { params }: RouteContext) {
  const missing = missingDataFolderMessage();
  if (missing) return NextResponse.json({ error: missing }, { status: 400 });
  const load = await loadStudio((await params).n);
  if (!load.ok) return NextResponse.json({ error: load.reason }, { status: NOT_FOUND[load.reason] });
  return NextResponse.json(load);
}

// Autosave. The edits are re-parsed against the current tailored HTML, so a
// tab left open across a regeneration cannot write edits for the old CV.
export async function PUT(req: Request, { params }: RouteContext) {
  const body = await readJsonObject<SaveBody & { edits?: unknown }>(req);
  if (!body) return NextResponse.json({ error: "bad json" }, { status: 400 });
  const missing = missingDataFolderMessage();
  if (missing) return NextResponse.json({ error: missing }, { status: 400 });
  const load = await loadStudio((await params).n);
  if (!load.ok) return NextResponse.json({ error: load.reason }, { status: NOT_FOUND[load.reason] });
  const parsed = parseEdits(body.edits, load.doc.sourceHash);
  if (!parsed) return NextResponse.json({ error: "edits required" }, { status: 400 });
  if (parsed.stale) return NextResponse.json({ error: "stale" }, { status: 409 });
  const stored = store(load.reportNum, parsed.edits, body);
  if ("refused" in stored) return refusal(stored.refused);
  return NextResponse.json({ ok: true, revision: stored.revision });
}

export async function POST(req: Request, { params }: RouteContext) {
  const n = (await params).n;
  const body = await readJsonObject<SaveBody & { op?: string; edits?: unknown; text?: unknown }>(req);
  if (!body) return NextResponse.json({ error: "bad json" }, { status: 400 });
  const missing = missingDataFolderMessage();
  if (missing) return NextResponse.json({ error: missing }, { status: 400 });
  if (body.op === "keywords") {
    if (typeof body.text !== "string" || body.text.length > 2000) return NextResponse.json({ error: "text required" }, { status: 400 });
    const keywords = await keywordsInText(n, body.text);
    return keywords ? NextResponse.json({ keywords }) : NextResponse.json({ error: "no-report" }, { status: 404 });
  }
  if (body.op === "restore-full-pdf") {
    const load = await loadStudio(n);
    if (!load.ok) return NextResponse.json({ error: load.reason }, { status: NOT_FOUND[load.reason] });
    // Save for apply holds this set for the whole render. Reset must not
    // publish the full PDF and then lose the race to that render's index write.
    if (saving.has(load.reportNum)) return NextResponse.json({ error: "busy" }, { status: 409 });
    // The reset itself would be refused, so Apply keeps the PDF of the other tab's edits.
    if (changedElsewhere(load.reportNum, load.doc.sourceHash, body)) return refusal("changed");
    const parsed = parseEdits(body.edits, load.doc.sourceHash);
    const cleared = parsed && !parsed.stale ? parsed.edits : null;
    saving.add(load.reportNum);
    try {
      // The cleared edits and the PDF Apply uses change together, or neither
      // does: another tab can save while this waits for the index lock. A newer
      // save from this same tab already holds the reset, so it is no reason to stop.
      let revision: string | undefined;
      const result = await restoreIndexedFullPdf(load.reportNum, () => {
        if (!cleared) return !changedElsewhere(load.reportNum, load.doc.sourceHash, body);
        const stored = store(load.reportNum, cleared, body);
        if ("revision" in stored) revision = stored.revision;
        return !("refused" in stored && stored.refused === "changed");
      });
      if (result.reason === "changed") return refusal("changed");
      return NextResponse.json({ ...result, revision });
    } catch (err) {
      if (err instanceof Error && err.name === "LockTimeoutError") return NextResponse.json({ error: "busy" }, { status: 409 });
      throw err;
    } finally {
      saving.delete(load.reportNum);
    }
  }
  if (body.op !== "save") return NextResponse.json({ error: "unknown op" }, { status: 400 });
  const load = await loadStudio(n);
  if (!load.ok) return NextResponse.json({ error: load.reason }, { status: NOT_FOUND[load.reason] });
  const parsed = parseEdits(body.edits, load.doc.sourceHash);
  if (!parsed) return NextResponse.json({ error: "edits required" }, { status: 400 });
  if (parsed.stale) return NextResponse.json({ error: "stale" }, { status: 409 });
  if (saving.has(load.reportNum)) return NextResponse.json({ error: "busy" }, { status: 409 });
  saving.add(load.reportNum);
  const token = acquireTrackerWrite();
  try {
    // Same order as PUT. An older Save for apply must not land after the page-exit write.
    const stored = store(load.reportNum, parsed.edits, body);
    if ("refused" in stored) return refusal(stored.refused);
    const result = await renderEditedPdf(load, parsed.edits);
    if (result.ok) {
      recordPdfExport(load.reportNum, null);
      return NextResponse.json({ ...result, revision: stored.revision });
    }
    const error = result.error.slice(0, 600);
    recordPdfExport(load.reportNum, { ok: false, error });
    return NextResponse.json({ error, revision: stored.revision }, { status: 422 });
  } finally {
    saving.delete(load.reportNum);
    releaseTrackerWrite(token);
  }
}
