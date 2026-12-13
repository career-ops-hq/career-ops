import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";
import { hasOversizedTask, MAX_TASK_TEXT, normalizeProgress } from "@/lib/prep.mjs";
import { readJsonFile } from "@/lib/json-file.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Prep checklist progress lives in the user's data folder, separate from the
// generated prep guides (those are never rewritten by ticking a box).
const file = () => path.join(careerOpsRoot(), "data", "prep-progress.json");

// Missing file -> empty progress. A damaged file is reported, not replaced:
// the viewer stops saving until the user fixes it, so no progress is lost.
export async function GET() {
  try {
    return Response.json(normalizeProgress(readJsonFile(file(), { ticks: {}, tasks: {} })));
  } catch {
    return Response.json(
      { error: "data/prep-progress.json could not be read. Fix or delete it, then reload." },
      { status: 500 },
    );
  }
}

// The viewer sends the whole progress object on every edit, so the body grows
// with it. normalizeProgress keeps up to 200 tasks per company, each a 40-char
// id and at most MAX_TASK_TEXT (300) characters: a full list of ASCII tasks is
// about 75 KB of JSON. 2 MiB holds 20 full lists (about 1.5 MB) plus about
// 600 KB of ticks, and stays bounded where the 1 MiB default would refuse a
// state the GET above returns.
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export async function PUT(req: Request) {
  const body = await readJsonObject(req, { maxBytes: MAX_BODY_BYTES });
  if (!body) return Response.json({ error: "Expected a JSON object." }, { status: 400 });
  if (hasOversizedTask(body)) {
    return Response.json({ error: `A task is longer than ${MAX_TASK_TEXT} characters. Shorten it.` }, { status: 400 });
  }
  try {
    atomicWrite(file(), JSON.stringify(normalizeProgress(body), null, 2));
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Could not write data/prep-progress.json." }, { status: 500 });
  }
}
