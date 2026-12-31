import { createHash } from "node:crypto";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readBytesUpTo } from "@/lib/json-body";
import {
  hasOversizedTask,
  MAX_TASK_TEXT,
  normalizeProgress,
  PROGRESS_EDIT_BYTES,
  progressBytes,
  progressStateLimit,
  taskLimitError,
} from "@/lib/prep.mjs";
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
// with it. A saved state may weigh up to 8 MiB (measured as the compact JSON
// the viewer sends), or as much as the progress already on disk when that was
// saved before this limit and is bigger; the body cap adds room for one edit
// on top. The route itself therefore takes any state the GET returns, and the
// body is still counted as it arrives. Next's proxy in front buffers only
// about 10 MiB of body (proxyClientMaxBodySize, see lib/jd-upload.mjs), so a
// body past that is cut short before this route sees it. Over the limit, the
// save is refused rather than trimmed, so nothing is silently dropped.

// 8 for the usual limit, one decimal for a larger grandfathered one.
const mib = (bytes: number) => {
  const n = bytes / (1024 * 1024);
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
};

export async function PUT(req: Request) {
  // The saved state's size, measured like the new one (compact JSON of the
  // normalized state), so the file's pretty-printing never adds allowance from
  // one save to the next. A missing file is empty progress; a damaged or
  // unreadable one (a symlink loop included) is refused like GET does, before
  // anything is written.
  let maxState: number;
  try {
    maxState = progressStateLimit(progressBytes(current()));
  } catch {
    return damaged();
  }
  const tooLarge = (limit: number) => Response.json(
    { error: `Your prep progress is over ${mib(limit)} MiB. Reload in case another tab saved a smaller version; otherwise remove some tasks, then try again.` },
    { status: 413 },
  );
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytesUpTo(req, maxState + PROGRESS_EDIT_BYTES);
  } catch {
    return Response.json({ error: "Expected a JSON object." }, { status: 400 }); // the upload broke off
  }
  if (bytes === null) return tooLarge(maxState);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return Response.json({ error: "Expected a JSON object." }, { status: 400 });
  }
  const body = parsed as Record<string, unknown>;
  if (hasOversizedTask(body)) {
    return Response.json({ error: `A task is longer than ${MAX_TASK_TEXT} characters. Shorten it.` }, { status: 400 });
  }
  // The body replaces the whole file, so a save made from an older version
  // would erase what another tab saved since. The viewer gets the newer
  // progress back and puts its own change on top (lib/prep-progress.mjs).
  // Optional: a caller that sends no revision replaces the file as before.
  // No await from here to the write, so no other request comes in between.
  // The state on disk is read here, once, after the upload: another request may
  // have changed it while the body was arriving, and both the revision and the
  // size budget are measured against what the write will replace.
  // All of it for the file a link leads to, so the save does not replace the link.
  let target: string;
  let saved: ReturnType<typeof current>;
  try {
    target = resolveUserFileWriteTarget(file());
    saved = current(target);
  } catch {
    return damaged();
  }
  if (body.revision !== undefined && body.revision !== saved.revision) {
    return Response.json({ error: "Your progress changed in another tab.", ...saved }, { status: 409 });
  }
  // After the revision check: an older list may be full where the newer one has room.
  const limit = taskLimitError(body);
  if (limit) return Response.json({ error: limit }, { status: 400 });
  const next = withRevision(normalizeProgress(body));
  // Also after it, for the same reason: an older state may be over the size
  // limit where the newer one is not.
  const writeLimit = progressStateLimit(progressBytes(saved));
  if (progressBytes(next) > writeLimit) return tooLarge(writeLimit);
  try {
    atomicWrite(target, JSON.stringify({ ticks: next.ticks, tasks: next.tasks }, null, 2));
    return Response.json({ ok: true, ...next }); // what is on disk now, which the viewer then displays
  } catch {
    return Response.json({ error: "Could not write data/prep-progress.json." }, { status: 500 });
  }
}
