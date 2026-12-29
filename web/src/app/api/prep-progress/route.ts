import { createHash } from "node:crypto";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";
import { hasOversizedTask, MAX_TASK_TEXT, normalizeProgress, taskLimitError } from "@/lib/prep.mjs";
import { readJsonFile } from "@/lib/json-file.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Prep checklist progress lives in the user's data folder, separate from the
// generated prep guides (those are never rewritten by ticking a box).
const file = () => path.join(careerOpsRoot(), "data", "prep-progress.json");

type Progress = ReturnType<typeof normalizeProgress>;

/** Progress as the viewer gets it, with the revision its next save starts from. */
const withRevision = (progress: Progress) => ({
  ...progress,
  revision: createHash("sha256").update(JSON.stringify(progress)).digest("hex"),
});
const current = (from = file()) => withRevision(normalizeProgress(readJsonFile(from, { ticks: {}, tasks: {} })));
const damaged = () => Response.json(
  { error: "data/prep-progress.json could not be read. Fix or delete it, then reload." },
  { status: 500 },
);

// Missing file -> empty progress. A damaged file is reported, not replaced:
// the viewer stops saving until the user fixes it, so no progress is lost.
export async function GET() {
  try {
    return Response.json(current());
  } catch {
    return damaged();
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
  // The file a link leads to, so the save does not replace the link.
  let target: string;
  try {
    target = resolveUserFileWriteTarget(file());
  } catch {
    return damaged();
  }
  // The body replaces the whole file, so a save made from an older version
  // would erase what another tab saved since. The viewer gets the newer
  // progress back and puts its own change on top (lib/prep-progress.mjs).
  // Optional: a caller that sends no revision replaces the file as before.
  // No await from here to the write, so no other request comes in between.
  if (body.revision !== undefined) {
    let saved: ReturnType<typeof current>;
    try {
      saved = current(target);
    } catch {
      return damaged();
    }
    if (body.revision !== saved.revision) {
      return Response.json({ error: "Your progress changed in another tab.", ...saved }, { status: 409 });
    }
  }
  // After the revision check: an older list may be full where the newer one has room.
  const limit = taskLimitError(body);
  if (limit) return Response.json({ error: limit }, { status: 400 });
  const next = withRevision(normalizeProgress(body));
  try {
    atomicWrite(target, JSON.stringify({ ticks: next.ticks, tasks: next.tasks }, null, 2));
    return Response.json({ ok: true, ...next }); // what is on disk now, which the viewer then displays
  } catch {
    return Response.json({ error: "Could not write data/prep-progress.json." }, { status: 500 });
  }
}
